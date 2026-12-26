/**
 * Authenticated HTTP proxy for Halo's direct Linear issues surface.
 * Injects the ServerSecretStore Linear token server-side so raw keys never reach the browser.
 */
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { API_MAX_BODY_BYTES } from "../http.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import { decodeIssueTrackerCredential, issueTrackerSecretName } from "./IssueTrackerHostLive.ts";

export const HALO_LINEAR_GRAPHQL_PATH = "/api/halo/linear/graphql";
export const HALO_LINEAR_STATUS_PATH = "/api/halo/linear/status";

const DEFAULT_LINEAR_API_URL = "https://api.linear.app/graphql";
const LINEAR_KIND = IssueTrackerKind.make("linear");
const LINEAR_UPSTREAM_TIMEOUT_MS = 25_000;
const WORKSPACE_CACHE_TTL_MS = 60_000;
const QUERY_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_CHARS = 4 * 1024 * 1024;
const MAX_CACHED_RESPONSE_CHARS = 512 * 1024;

interface UpstreamResponse {
  readonly status: number;
  readonly text: string;
}

interface CachedReadEntry {
  readonly tokenFp: string;
  readonly text: string;
  readonly expiresAt: number;
}

/** Non-reversible two-lane 32-bit FNV-1a fingerprint so raw API keys never enter cache keys. */
function fingerprintToken(token: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${token.length}`;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalizeJson(item))).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalizeJson(entryValue)}`).join(",")}}`;
}

function isWorkspaceMetadataQuery(query: string, operationName?: string | null): boolean {
  if (
    operationName === "HaloWorkspace" ||
    operationName === "HaloViewer" ||
    operationName === "HaloOptions"
  ) {
    return true;
  }
  return /\bquery\s+(?:HaloWorkspace|HaloViewer|HaloOptions)\b/u.test(query);
}

function isCacheableGraphqlResponse(status: number, text: string): boolean {
  if (status !== 200 || text.length > MAX_CACHED_RESPONSE_CHARS) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    Predicate.isObject(parsed) &&
    Predicate.isObject(parsed.data) &&
    (parsed.errors === undefined || (Array.isArray(parsed.errors) && parsed.errors.length === 0))
  );
}

interface ProxyCacheState {
  readonly readCache: Map<string, CachedReadEntry>;
  readonly inFlightReads: Flights<Option.Option<UpstreamResponse>>;
  readonly inFlightTokens: Flights<string | null>;
}

type Flights<A> = Map<string, Deferred.Deferred<Option.Option<A>>>;

// The enclosing request owns the span. Claim and cleanup must stay masked together, but
// disconnecting a client must still interrupt a wait or the upstream operation.
const coalesce = Effect.fnUntraced(function* <A, R>(
  flights: Flights<A>,
  key: string,
  run: Effect.Effect<A, never, R>,
  cache?: {
    readonly refresh: (() => void) | undefined;
    readonly get: () => A | undefined;
    readonly set: (value: A) => void;
  },
) {
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (cache?.refresh) {
        cache.refresh();
      } else {
        while (true) {
          const cached = cache?.get();
          if (cached !== undefined) return cached;
          const pending = flights.get(key);
          if (pending === undefined) break;
          const outcome = yield* restore(Deferred.await(pending));
          if (Option.isSome(outcome)) return outcome.value;
        }
      }
      const deferred = Deferred.makeUnsafe<Option.Option<A>>();
      flights.set(key, deferred);
      return yield* restore(run).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            // A refresh or mutation can detach a read while its subscribers still need its result.
            try {
              if (flights.get(key) !== deferred) return;
              flights.delete(key);
              if (Exit.isSuccess(exit)) cache?.set(exit.value);
            } finally {
              Deferred.doneUnsafe(deferred, Exit.succeed(Exit.getSuccess(exit)));
            }
          }),
        ),
      );
    }),
  );
});

function makeProxyCacheState(): ProxyCacheState {
  return {
    readCache: new Map(),
    inFlightReads: new Map(),
    inFlightTokens: new Map(),
  };
}

function invalidateTokenCache(state: ProxyCacheState, tokenFp: string): void {
  for (const [key, entry] of state.readCache) {
    if (entry.tokenFp === tokenFp) {
      state.readCache.delete(key);
    }
  }
  const prefix = `${tokenFp}\0`;
  for (const key of state.inFlightReads.keys()) {
    if (key.startsWith(prefix)) {
      state.inFlightReads.delete(key);
    }
  }
}

function getCachedRead(state: ProxyCacheState, key: string, now: number): string | null {
  const entry = state.readCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    state.readCache.delete(key);
    return null;
  }
  // Refresh LRU order.
  state.readCache.delete(key);
  state.readCache.set(key, entry);
  return entry.text;
}

function setCachedRead(
  { readCache }: ProxyCacheState,
  key: string,
  entry: CachedReadEntry,
  now: number,
): void {
  readCache.delete(key);
  let chars = key.length + entry.text.length;
  if (chars > MAX_CACHE_CHARS) return;

  // Workspace metadata can outlive newer issue reads, so expiry order differs from LRU order.
  for (const [otherKey, other] of readCache) {
    if (other.expiresAt <= now) {
      readCache.delete(otherKey);
    } else {
      chars += otherKey.length + other.text.length;
    }
  }
  for (const [oldestKey, oldest] of readCache) {
    if (readCache.size < MAX_CACHE_ENTRIES && chars <= MAX_CACHE_CHARS) break;
    readCache.delete(oldestKey);
    chars -= oldestKey.length + oldest.text.length;
  }
  readCache.set(key, entry);
}

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

const LinearProxyConfig = Config.all({
  apiUrl: Config.String("T3CODE_LINEAR_API_URL").pipe(Config.withDefault(DEFAULT_LINEAR_API_URL)),
});

const HaloLinearGraphqlBody = Schema.Struct({
  query: Schema.String,
  variables: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  operationName: Schema.optional(Schema.NullOr(Schema.String)),
  accountId: Schema.optional(Schema.NullOr(IssueTrackerAccountId)),
  bypassCache: Schema.optional(Schema.Boolean),
});

const decodeGraphqlBody = Schema.decodeUnknownEffect(HaloLinearGraphqlBody);

/**
 * True when any operation in the document could be a mutation, since `operationName` can select a
 * later one. The keyword inside a comment or string also counts, which only asks for more access.
 */
export function isGraphqlMutation(query: string): boolean {
  return /\bmutation\b/u.test(query);
}

const authenticateRawRoute = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
        EnvironmentAuth.serverAuthCredentialFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
});

const requireSessionScope = (
  session: EnvironmentAuth.AuthenticatedSession,
  scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) => (session.scopes.includes(scope) ? Effect.void : failEnvironmentScopeRequired(scope));

const readTokenForAccount = Effect.fn("haloLinearProxy.readTokenForAccount")(function* (
  accountId: IssueTrackerAccountId | null,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(issueTrackerSecretName(LINEAR_KIND, accountId));
  if (Option.isNone(stored)) return null;
  const token = decodeIssueTrackerCredential(stored.value).token.trim();
  return token.length > 0 ? token : null;
});

const resolveStoredLinearToken = Effect.fn("haloLinearProxy.resolveStoredLinearToken")(function* (
  bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"],
  accountId: IssueTrackerAccountId | null | undefined,
) {
  if (accountId !== undefined && accountId !== null) {
    return yield* readTokenForAccount(accountId);
  }
  const primary = yield* readTokenForAccount(null);
  if (primary !== null) return primary;

  const accounts = yield* bindings.listAccounts.pipe(
    Effect.orElseSucceed(
      () => [] as ReadonlyArray<{ tracker: IssueTrackerKind; accountId: IssueTrackerAccountId }>,
    ),
  );
  for (const account of accounts) {
    if (account.tracker !== LINEAR_KIND) continue;
    const token = yield* readTokenForAccount(account.accountId);
    if (token !== null) return token;
  }
  return null;
});

const resolveStoredLinearTokenCoalesced = Effect.fn(
  "haloLinearProxy.resolveStoredLinearTokenCoalesced",
)(function* (
  cacheState: ProxyCacheState,
  bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"],
  accountId: IssueTrackerAccountId | null | undefined,
) {
  return yield* coalesce(
    cacheState.inFlightTokens,
    accountId ?? "",
    resolveStoredLinearToken(bindings, accountId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read stored Linear credential for Halo proxy", {
          reason: cause._tag,
        }).pipe(Effect.as(null)),
      ),
    ),
  );
});

const jsonResponse = (body: unknown, status: number) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: NO_STORE_HEADERS,
  });

const makeStatusRoute = (
  cacheState: ProxyCacheState,
  bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"],
) =>
  HttpRouter.add(
    "GET",
    HALO_LINEAR_STATUS_PATH,
    Effect.gen(function* () {
      const session = yield* authenticateRawRoute();
      yield* requireSessionScope(session, AuthOrchestrationReadScope);
      const token = yield* resolveStoredLinearTokenCoalesced(cacheState, bindings, null);
      return jsonResponse({ connected: token !== null }, 200);
    }).pipe(
      Effect.catchTags({
        EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
        EnvironmentInternalError: HttpServerRespondable.toResponse,
        EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      }),
    ),
  );

function bodyErrorResponse(error: HttpServerError.HttpServerError) {
  return error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge"
    ? jsonResponse(
        { error: "payload_too_large", message: "Request body exceeds maximum size." },
        413,
      )
    : jsonResponse({ error: "invalid_request", message: "Request body must be valid JSON." }, 400);
}

const makeGraphqlRoute = (
  cacheState: ProxyCacheState,
  bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"],
) =>
  HttpRouter.add(
    "POST",
    HALO_LINEAR_GRAPHQL_PATH,
    Effect.gen(function* () {
      const session = yield* authenticateRawRoute();
      yield* requireSessionScope(session, AuthOrchestrationReadScope);

      const rawRequest = yield* HttpServerRequest.HttpServerRequest;
      const rawContentLength = Number(rawRequest.headers["content-length"]);
      if (Number.isFinite(rawContentLength) && rawContentLength > API_MAX_BODY_BYTES) {
        return jsonResponse(
          { error: "payload_too_large", message: "Request body exceeds maximum size." },
          413,
        );
      }

      // Decompression reads the stream directly, bypassing MaxBodySize on chunked input.
      let bodyRequest = rawRequest;
      if (rawRequest.headers["content-encoding"] && !Number.isFinite(rawContentLength)) {
        const raw = yield* rawRequest.arrayBuffer.pipe(Effect.result);
        if (raw._tag === "Failure") return bodyErrorResponse(raw.failure);
        bodyRequest = HttpServerRequest.fromClientRequest(
          HttpClientRequest.post(rawRequest.url).pipe(
            HttpClientRequest.setHeaders(rawRequest.headers),
            HttpClientRequest.bodyUint8Array(new Uint8Array(raw.success), "application/json"),
          ),
        );
      }

      return yield* HttpMiddleware.decompression({
        maxDecompressedSize: API_MAX_BODY_BYTES,
      })(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const parsedBody = yield* request.json.pipe(Effect.result);
          if (parsedBody._tag === "Failure") return bodyErrorResponse(parsedBody.failure);

          const decoded = yield* decodeGraphqlBody(parsedBody.success).pipe(Effect.option);
          if (Option.isNone(decoded) || decoded.value.query.trim().length === 0) {
            return jsonResponse(
              { error: "invalid_request", message: "A non-empty GraphQL query is required." },
              400,
            );
          }

          const { query, variables, operationName, accountId, bypassCache } = decoded.value;
          const mutation = isGraphqlMutation(query);
          if (mutation) {
            yield* requireSessionScope(session, AuthOrchestrationOperateScope);
          }

          const token = yield* resolveStoredLinearTokenCoalesced(cacheState, bindings, accountId);
          if (token === null) {
            return jsonResponse(
              { error: "linear_not_connected", message: "Linear is not connected on this server." },
              404,
            );
          }

          const { apiUrl } = yield* Effect.orElseSucceed(LinearProxyConfig, () => ({
            apiUrl: DEFAULT_LINEAR_API_URL,
          }));
          const httpClient = yield* HttpClient.HttpClient;
          const tokenFp = fingerprintToken(token);

          const executeUpstream = () => {
            const upstreamRequest = HttpClientRequest.post(apiUrl).pipe(
              HttpClientRequest.setHeader("authorization", token),
              HttpClientRequest.bodyJsonUnsafe({
                query,
                ...(variables !== undefined ? { variables } : {}),
                ...(operationName !== undefined && operationName !== null ? { operationName } : {}),
              }),
            );
            return httpClient.execute(upstreamRequest).pipe(
              Effect.flatMap((response) =>
                response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
              ),
              Effect.timeoutOption(LINEAR_UPSTREAM_TIMEOUT_MS),
              Effect.catch((cause) =>
                Effect.logWarning("Halo Linear proxy upstream request failed", {
                  reason: cause._tag,
                }).pipe(Effect.as(Option.none<UpstreamResponse>())),
              ),
            );
          };

          let upstreamResult: Option.Option<UpstreamResponse>;
          if (mutation) {
            const invalidate = Effect.sync(() => invalidateTokenCache(cacheState, tokenFp));
            upstreamResult = yield* Effect.acquireUseRelease(
              invalidate,
              executeUpstream,
              () => invalidate,
            );
          } else {
            const cacheKey = `${tokenFp}\0${apiUrl}\0${query.trim()}\0${operationName ?? ""}\0${canonicalizeJson(variables ?? null)}`;
            const clock = yield* Clock.Clock;
            upstreamResult = yield* coalesce(
              cacheState.inFlightReads,
              cacheKey,
              Effect.suspend(executeUpstream),
              {
                refresh: bypassCache ? () => cacheState.readCache.delete(cacheKey) : undefined,
                get: () => {
                  const text = getCachedRead(cacheState, cacheKey, clock.currentTimeMillisUnsafe());
                  return text === null ? undefined : Option.some({ status: 200, text });
                },
                set: (outcome) => {
                  if (
                    Option.isNone(outcome) ||
                    !isCacheableGraphqlResponse(outcome.value.status, outcome.value.text)
                  ) {
                    return;
                  }
                  const ttlMs = isWorkspaceMetadataQuery(query, operationName)
                    ? WORKSPACE_CACHE_TTL_MS
                    : QUERY_CACHE_TTL_MS;
                  const now = clock.currentTimeMillisUnsafe();
                  setCachedRead(
                    cacheState,
                    cacheKey,
                    {
                      tokenFp,
                      text: outcome.value.text,
                      expiresAt: now + ttlMs,
                    },
                    now,
                  );
                },
              },
            );
          }

          if (Option.isNone(upstreamResult)) {
            return jsonResponse(
              { error: "linear_upstream_error", message: "Could not reach Linear." },
              502,
            );
          }

          return HttpServerResponse.text(upstreamResult.value.text, {
            status: upstreamResult.value.status,
            contentType: "application/json",
            headers: NO_STORE_HEADERS,
          });
        }),
      ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, bodyRequest));
    }).pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(API_MAX_BODY_BYTES)),
      Effect.catchTags({
        EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
        EnvironmentInternalError: HttpServerRespondable.toResponse,
        EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      }),
    ),
  );

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
    const cacheState = makeProxyCacheState();
    return Layer.mergeAll(
      makeStatusRoute(cacheState, bindings),
      makeGraphqlRoute(cacheState, bindings),
    );
  }),
);
