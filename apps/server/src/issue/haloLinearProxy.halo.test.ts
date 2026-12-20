import { expect, it } from "@effect/vitest";
import { describe } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  IssueTrackerAccountId,
  IssueTrackerKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  HttpClient,
  HttpClientError,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  HALO_LINEAR_GRAPHQL_PATH,
  HALO_LINEAR_STATUS_PATH,
  isGraphqlMutation,
  layer as layerHaloLinearProxyRoutes,
} from "./haloLinearProxy.halo.ts";
import { encodeIssueTrackerCredential, issueTrackerSecretName } from "./IssueTrackerHostLive.ts";

const LINEAR_KIND = IssueTrackerKind.make("linear");

const layerBase = Layer.mergeAll(EnvironmentAuth.layer, IssueTrackerBindings.layer).pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "halo-linear-proxy-test-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

describe("isGraphqlMutation", () => {
  it("distinguishes GraphQL mutations from queries, even with leading comments", () => {
    expect(isGraphqlMutation("query HaloViewer { viewer { id } }")).toBe(false);
    expect(isGraphqlMutation("  mutation HaloCreate($input: IssueCreateInput!) { ok }")).toBe(true);
    expect(isGraphqlMutation("# comment\n  # another\nmutation HaloUpdate { ok }")).toBe(true);
    expect(isGraphqlMutation("query HaloLabels { mutationCount }")).toBe(false);
  });

  it("finds mutations that operationName could select from later in the document", () => {
    expect(isGraphqlMutation("query A { viewer { id } } mutation B { issueDelete }")).toBe(true);
    expect(isGraphqlMutation(",query A{ok}mutation{issueDelete}")).toBe(true);
    expect(isGraphqlMutation('query A($s: String = "#") { ok } mutation B { ok }')).toBe(true);
  });
});

it.layer(layerBase)("Halo Linear HTTP proxy", (it) => {
  const runRequest = (
    request: Request,
    httpClient: HttpClient.HttpClient = HttpClient.make(() =>
      Effect.die("unexpected upstream call"),
    ),
  ) =>
    Effect.gen(function* () {
      const route = yield* HttpRouter.toHttpEffect(layerHaloLinearProxyRoutes);
      const response = yield* route.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(request),
        ),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );
      return HttpServerResponse.toWeb(response);
    });

  it.effect("rejects unauthenticated requests to both status and graphql endpoints", () =>
    Effect.gen(function* () {
      const statusResponse = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_STATUS_PATH}`, { method: "GET" }),
      );
      expect(statusResponse.status).toBe(401);

      const graphqlResponse = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "query HaloViewer { viewer { id } }" }),
        }),
      );
      expect(graphqlResponse.status).toBe(401);
    }),
  );

  it.effect("reports disconnected status and returns 404 when no Linear token is saved", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* secrets.remove(issueTrackerSecretName(LINEAR_KIND, null));
      const session = yield* auth.issueSession({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });

      const statusRes = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_STATUS_PATH}`, {
          method: "GET",
          headers: { authorization: `Bearer ${session.token}` },
        }),
      );
      expect(statusRes.status).toBe(200);
      expect(yield* Effect.promise(() => statusRes.json())).toEqual({ connected: false });

      const graphqlRes = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ query: "query HaloViewer { viewer { id } }" }),
        }),
      );
      expect(graphqlRes.status).toBe(404);
      expect(yield* Effect.promise(() => graphqlRes.json())).toMatchObject({
        error: "linear_not_connected",
      });
    }),
  );

  it.effect("forwards GraphQL queries using the stored secret without leaking the API key", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const storedKey = "lin_api_super_secret_key_42";
      yield* secrets.set(
        issueTrackerSecretName(LINEAR_KIND, null),
        encodeIssueTrackerCredential({ token: storedKey, fields: {} }),
      );
      const session = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });

      const captured: Array<{ url: string; authHeader: string | undefined; body: unknown }> = [];
      const mockClient = HttpClient.make((req) =>
        Effect.sync(() => {
          const bodyText =
            req.body._tag === "Uint8Array" ? new TextDecoder().decode(req.body.body) : "";
          captured.push({
            url: req.url,
            authHeader: req.headers.authorization,
            body: bodyText ? JSON.parse(bodyText) : null,
          });
          return HttpClientResponse.fromWeb(
            req,
            new Response(JSON.stringify({ data: { viewer: { id: "u1", name: "Zach" } } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }),
      );

      const statusRes = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_STATUS_PATH}`, {
          method: "GET",
          headers: { authorization: `Bearer ${session.token}` },
        }),
        mockClient,
      );
      expect(statusRes.status).toBe(200);
      const statusText = yield* Effect.promise(() => statusRes.text());
      expect(JSON.parse(statusText)).toEqual({ connected: true });
      expect(statusText).not.toContain(storedKey);

      const graphqlRes = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            query: "query HaloViewer { viewer { id name } }",
            variables: { first: 50 },
          }),
        }),
        mockClient,
      );
      expect(graphqlRes.status).toBe(200);
      expect(graphqlRes.headers.get("cache-control")).toBe("private, no-store");
      const graphqlText = yield* Effect.promise(() => graphqlRes.text());
      expect(JSON.parse(graphqlText)).toEqual({ data: { viewer: { id: "u1", name: "Zach" } } });
      expect(graphqlText).not.toContain(storedKey);
      expect(captured).toEqual([
        {
          url: "https://api.linear.app/graphql",
          authHeader: storedKey,
          body: {
            query: "query HaloViewer { viewer { id name } }",
            variables: { first: 50 },
          },
        },
      ]);

      // Read-only session cannot execute mutations.
      const mutationRes = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            query:
              "mutation HaloCreate($input: IssueCreateInput!) { issueCreate(input:$input) { success } }",
            variables: { input: { title: "Test", teamId: "t1" } },
          }),
        }),
        mockClient,
      );
      expect(mutationRes.status).toBe(403);
    }),
  );

  it.effect(
    "falls back to named Linear accounts and returns 502 on upstream failure without leaking secrets",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
        const namedAccountId = IssueTrackerAccountId.make("acct-linear-2");
        const namedKey = "lin_api_named_account_secret";

        yield* secrets.remove(issueTrackerSecretName(LINEAR_KIND, null));
        yield* bindings.addAccount({
          tracker: LINEAR_KIND,
          accountId: namedAccountId,
          createdAt: "2026-12-19T00:00:00.000Z",
        });
        yield* secrets.set(
          issueTrackerSecretName(LINEAR_KIND, namedAccountId),
          encodeIssueTrackerCredential({ token: namedKey, fields: {} }),
        );

        const session = yield* auth.issueSession({
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        });

        const seenAuth: string[] = [];
        const failingClient = HttpClient.make((req) => {
          if (req.headers.authorization) seenAuth.push(req.headers.authorization);
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request: req,
                cause: new Error(`ECONNREFUSED with ${namedKey}`),
              }),
            }),
          );
        });

        const res = yield* runRequest(
          new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              query:
                "mutation HaloComment($input: CommentCreateInput!) { commentCreate(input:$input) { success } }",
              variables: { input: { issueId: "i1", body: "hello" } },
            }),
          }),
          failingClient,
        );

        expect(seenAuth).toEqual([namedKey]);
        expect(res.status).toBe(502);
        const text = yield* Effect.promise(() => res.text());
        expect(text).not.toContain(namedKey);
        expect(JSON.parse(text)).toMatchObject({ error: "linear_upstream_error" });
      }),
  );

  it.effect("returns 400 for malformed request payloads", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const session = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });

      const res = yield* runRequest(
        new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ query: "   " }),
        }),
      );
      expect(res.status).toBe(400);
    }),
  );
});
