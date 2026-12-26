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
  if (!text.includes('"errors"')) {
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return false;
    const errors = (parsed as { readonly errors?: unknown }).errors;
    return !Array.isArray(errors) || errors.length === 0;
  } catch {
    return false;
  }
}

interface ProxyCacheState {
  readonly readCache: Map<string, CachedReadEntry>;
  readonly inFlightReads: Map<
    string,
    Deferred.Deferred<SingleflightOutcome<Option.Option<UpstreamResponse>>>
  >;
  readonly inFlightTokens: Map<string, Deferred.Deferred<SingleflightOutcome<string | null>>>;
  readonly mutationGenerations: Map<string, number>;
}

type SingleflightOutcome<A> =
  | { readonly _tag: "done"; readonly value: A }
  | { readonly _tag: "aborted" };

function makeProxyCacheState(): ProxyCacheState {
  return {
    readCache: new Map(),
    inFlightReads: new Map(),
    inFlightTokens: new Map(),
    mutationGenerations: new Map(),
  };
}

function invalidateTokenCache(state: ProxyCacheState, tokenFp: string): void {
  state.mutationGenerations.set(tokenFp, (state.mutationGenerations.get(tokenFp) ?? 0) + 1);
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

function setCachedRead(state: ProxyCacheState, key: string, entry: CachedReadEntry): void {
  if (state.readCache.has(key)) {
    state.readCache.delete(key);
  } else if (state.readCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = state.readCache.keys().next().value;
    if (oldestKey !== undefined) {
      state.readCache.delete(oldestKey);
    }
  }
  state.readCache.set(key, entry);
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
  const key = accountId ?? "";
  while (true) {
    const existing = cacheState.inFlightTokens.get(key);
    if (existing !== undefined) {
      const outcome = yield* Deferred.await(existing);
      if (outcome._tag === "done") return outcome.value;
      continue;
    }
    const deferred = yield* Deferred.make<SingleflightOutcome<string | null>>();
    cacheState.inFlightTokens.set(key, deferred);
    return yield* resolveStoredLinearToken(bindings, accountId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read stored Linear credential for Halo proxy", {
          reason: cause._tag,
        }).pipe(Effect.as(null)),
      ),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (cacheState.inFlightTokens.get(key) === deferred) {
            cacheState.inFlightTokens.delete(key);
          }
          Deferred.doneUnsafe(
            deferred,
            Exit.succeed(
              Exit.isSuccess(exit)
                ? { _tag: "done" as const, value: exit.value }
                : { _tag: "aborted" as const },
            ),
          );
        }),
      ),
    );
  }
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

          let upstreamResult: Option.Option<UpstreamResponse> = Option.none();
          if (mutation) {
            invalidateTokenCache(cacheState, tokenFp);
            upstreamResult = yield* executeUpstream();
            invalidateTokenCache(cacheState, tokenFp);
          } else {
            const cacheKey = `${tokenFp}\0${apiUrl}\0${query.trim()}\0${operationName ?? ""}\0${canonicalizeJson(variables ?? null)}`;
            while (true) {
              const now = yield* Clock.currentTimeMillis;
              const cached = bypassCache ? null : getCachedRead(cacheState, cacheKey, now);
              if (cached !== null) {
                return HttpServerResponse.text(cached, {
                  status: 200,
                  contentType: "application/json",
                  headers: NO_STORE_HEADERS,
                });
              }

              const existingInFlight = bypassCache
                ? undefined
                : cacheState.inFlightReads.get(cacheKey);
              if (existingInFlight !== undefined) {
                const awaited = yield* Deferred.await(existingInFlight);
                if (awaited._tag === "done") {
                  upstreamResult = awaited.value;
                  break;
                }
                continue;
              }

              const startedGeneration = cacheState.mutationGenerations.get(tokenFp) ?? 0;
              const deferred =
                yield* Deferred.make<SingleflightOutcome<Option.Option<UpstreamResponse>>>();
              if (!bypassCache) {
                cacheState.inFlightReads.set(cacheKey, deferred);
              }
              upstreamResult = yield* executeUpstream().pipe(
                Effect.onExit((exit) =>
                  Effect.gen(function* () {
                    const completedAt = yield* Clock.currentTimeMillis;
                    if (cacheState.inFlightReads.get(cacheKey) === deferred) {
                      cacheState.inFlightReads.delete(cacheKey);
                    }
                    if (!Exit.isSuccess(exit)) {
                      Deferred.doneUnsafe(deferred, Exit.succeed({ _tag: "aborted" as const }));
                      return;
                    }
                    const outcome = exit.value;
                    if (
                      Option.isSome(outcome) &&
                      (cacheState.mutationGenerations.get(tokenFp) ?? 0) === startedGeneration &&
                      isCacheableGraphqlResponse(outcome.value.status, outcome.value.text)
                    ) {
                      const ttlMs = isWorkspaceMetadataQuery(query, operationName)
                        ? WORKSPACE_CACHE_TTL_MS
                        : QUERY_CACHE_TTL_MS;
                      setCachedRead(cacheState, cacheKey, {
                        tokenFp,
                        text: outcome.value.text,
                        expiresAt: completedAt + ttlMs,
                      });
                    }
                    Deferred.doneUnsafe(
                      deferred,
                      Exit.succeed({ _tag: "done" as const, value: outcome }),
                    );
                  }),
                ),
              );
              break;
            }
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
