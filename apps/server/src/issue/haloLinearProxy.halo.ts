/**
 * Authenticated HTTP proxy for Halo's direct Linear issues surface.
 * Injects the ServerSecretStore Linear token server-side so raw keys never reach the browser.
 */
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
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

const jsonResponse = (body: unknown, status: number) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: NO_STORE_HEADERS,
  });

const makeStatusRoute = (
  bindings: IssueTrackerBindings.IssueTrackerBindingsRepository["Service"],
) =>
  HttpRouter.add(
    "GET",
    HALO_LINEAR_STATUS_PATH,
    Effect.gen(function* () {
      const session = yield* authenticateRawRoute();
      yield* requireSessionScope(session, AuthOrchestrationReadScope);
      const token = yield* resolveStoredLinearToken(bindings, null).pipe(
        Effect.orElseSucceed(() => null),
      );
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

          const { query, variables, operationName, accountId } = decoded.value;
          if (isGraphqlMutation(query)) {
            yield* requireSessionScope(session, AuthOrchestrationOperateScope);
          }

          const token = yield* resolveStoredLinearToken(bindings, accountId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to read stored Linear credential for Halo proxy", {
                reason: cause._tag,
              }).pipe(Effect.as(null)),
            ),
          );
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
          const upstreamRequest = HttpClientRequest.post(apiUrl).pipe(
            HttpClientRequest.setHeader("authorization", token),
            HttpClientRequest.bodyJsonUnsafe({
              query,
              ...(variables !== undefined ? { variables } : {}),
              ...(operationName !== undefined && operationName !== null ? { operationName } : {}),
            }),
          );

          const upstreamResult = yield* httpClient.execute(upstreamRequest).pipe(
            Effect.flatMap((response) =>
              response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
            ),
            Effect.timeoutOption(LINEAR_UPSTREAM_TIMEOUT_MS),
            Effect.catch((cause) =>
              Effect.logWarning("Halo Linear proxy upstream request failed", {
                reason: cause._tag,
              }).pipe(Effect.as(Option.none())),
            ),
          );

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
    return Layer.mergeAll(makeStatusRoute(bindings), makeGraphqlRoute(bindings));
  }),
);
