import * as NodeZlib from "node:zlib";

import { expect, it } from "@effect/vitest";
import { describe } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as TestClock from "effect/testing/TestClock";

import { makeDpopKey } from "../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { API_MAX_BODY_BYTES } from "../http.ts";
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
      const parsedUrl = new URL(request.url);
      const serverRequest = HttpServerRequest.fromWeb(request);
      const requestWithHost =
        serverRequest.headers.host === undefined
          ? serverRequest.modify({
              headers: Headers.set(serverRequest.headers, "host", parsedUrl.host),
            })
          : serverRequest;
      const response = yield* route.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, requestWithHost),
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

  it.effect(
    "authenticates DPoP sessions once for mutations, enforces both scopes, and rejects proof replay",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const storedKey = "lin_api_dpop_secret_key";
        yield* secrets.set(
          issueTrackerSecretName(LINEAR_KIND, null),
          encodeIssueTrackerCredential({ token: storedKey, fields: {} }),
        );

        const upstreamCalls: Array<unknown> = [];
        const mockClient = HttpClient.make((req) =>
          Effect.sync(() => {
            const bodyText =
              req.body._tag === "Uint8Array" ? new TextDecoder().decode(req.body.body) : "";
            upstreamCalls.push(bodyText ? JSON.parse(bodyText) : null);
            return HttpClientResponse.fromWeb(
              req,
              new Response(JSON.stringify({ data: { result: { success: true } } }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }),
        );

        const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
        const graphqlUrl = `https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`;
        const statusUrl = `https://halo.test${HALO_LINEAR_STATUS_PATH}`;
        const issueDpopToken = (
          scopes: ReadonlyArray<
            typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope
          >,
          proofKeyThumbprint: string,
        ) =>
          auth.issuePairingCredential({ scopes }).pipe(
            Effect.flatMap((pairing) =>
              auth.exchangeBootstrapCredentialForAccessToken(
                pairing.credential,
                undefined,
                { deviceType: "desktop" },
                { proofKeyThumbprint },
              ),
            ),
            Effect.map((result) => result.access_token),
          );
        const mutationBody = JSON.stringify({
          query:
            "mutation HaloUpdate($id:String!,$input:IssueUpdateInput!) { result:issueUpdate(id:$id,input:$input) { success } }",
          variables: { id: "iss-1", input: { title: "Updated" } },
        });
        const queryBody = JSON.stringify({
          query: "query HaloViewer { viewer { id } }",
        });

        // Authorized DPoP session with read + operate scopes succeeds on status, query, and mutation.
        const rwKey = makeDpopKey();
        const rwToken = yield* issueDpopToken(
          [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          rwKey.thumbprint,
        );

        const statusRes = yield* runRequest(
          new Request(statusUrl, {
            method: "GET",
            headers: {
              authorization: `DPoP ${rwToken}`,
              dpop: rwKey.sign({ method: "GET", url: statusUrl, token: rwToken, iat: now }),
            },
          }),
          mockClient,
        );
        expect(statusRes.status).toBe(200);
        expect(yield* Effect.promise(() => statusRes.json())).toEqual({ connected: true });

        const mutationProof = rwKey.sign({
          method: "POST",
          url: graphqlUrl,
          token: rwToken,
          iat: now,
        });
        const mutationRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `DPoP ${rwToken}`,
              dpop: mutationProof,
              "content-type": "application/json",
            },
            body: mutationBody,
          }),
          mockClient,
        );
        expect(mutationRes.status).toBe(200);
        expect(upstreamCalls).toHaveLength(1);

        // Replaying the exact same DPoP proof on a second request is rejected with 401 replay.
        const replayRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `DPoP ${rwToken}`,
              dpop: mutationProof,
              "content-type": "application/json",
            },
            body: mutationBody,
          }),
          mockClient,
        );
        expect(replayRes.status).toBe(401);
        expect(yield* Effect.promise(() => replayRes.json())).toMatchObject({
          _tag: "EnvironmentAuthInvalidError",
          dpopFailureReason: "replay",
        });
        expect(upstreamCalls).toHaveLength(1);

        // DPoP read-only session is allowed queries (200) and denied mutations (403).
        const roKey = makeDpopKey();
        const roToken = yield* issueDpopToken([AuthOrchestrationReadScope], roKey.thumbprint);
        const roQueryRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `DPoP ${roToken}`,
              dpop: roKey.sign({
                method: "POST",
                url: graphqlUrl,
                token: roToken,
                iat: now,
              }),
              "content-type": "application/json",
            },
            body: queryBody,
          }),
          mockClient,
        );
        expect(roQueryRes.status).toBe(200);
        expect(upstreamCalls).toHaveLength(2);

        const roMutationRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `DPoP ${roToken}`,
              dpop: roKey.sign({
                method: "POST",
                url: graphqlUrl,
                token: roToken,
                iat: now,
              }),
              "content-type": "application/json",
            },
            body: mutationBody,
          }),
          mockClient,
        );
        expect(roMutationRes.status).toBe(403);
        expect(upstreamCalls).toHaveLength(2);

        // Operate-only session (missing read scope) is denied on mutations without calling upstream.
        const opOnlyKey = makeDpopKey();
        const opOnlyToken = yield* issueDpopToken(
          [AuthOrchestrationOperateScope],
          opOnlyKey.thumbprint,
        );
        const opOnlyMutationRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `DPoP ${opOnlyToken}`,
              dpop: opOnlyKey.sign({
                method: "POST",
                url: graphqlUrl,
                token: opOnlyToken,
                iat: now,
              }),
              "content-type": "application/json",
            },
            body: mutationBody,
          }),
          mockClient,
        );
        expect(opOnlyMutationRes.status).toBe(403);
        expect(upstreamCalls).toHaveLength(2);
      }),
  );

  it.effect(
    "enforces the 1 MiB raw and decompressed body limit before parsing and allows valid gzip payloads",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        yield* secrets.set(
          issueTrackerSecretName(LINEAR_KIND, null),
          encodeIssueTrackerCredential({ token: "lin_api_size_test", fields: {} }),
        );
        const session = yield* auth.issueSession({
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        });

        let upstreamCalls = 0;
        const mockClient = HttpClient.make((req) =>
          Effect.sync(() => {
            upstreamCalls += 1;
            return HttpClientResponse.fromWeb(
              req,
              new Response(JSON.stringify({ data: { viewer: { id: "u1" } } }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }),
        );

        const graphqlUrl = `https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`;
        const smallJson = JSON.stringify({ query: "query HaloViewer { viewer { id } }" });

        // Valid gzip payload within limit succeeds.
        const validGzipRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
              "content-encoding": "gzip",
            },
            body: NodeZlib.gzipSync(smallJson),
          }),
          mockClient,
        );
        expect(validGzipRes.status).toBe(200);
        expect(upstreamCalls).toBe(1);

        // Oversized raw uncompressed JSON (> 1 MiB) is rejected with 413 without calling upstream.
        const oversizedRaw = JSON.stringify({
          query: "query HaloViewer { viewer { id } }",
          variables: { padding: "x".repeat(API_MAX_BODY_BYTES) },
        });
        expect(Buffer.byteLength(oversizedRaw)).toBeGreaterThan(API_MAX_BODY_BYTES);
        const rawTooLargeRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
            },
            body: oversizedRaw,
          }),
          mockClient,
        );
        expect(rawTooLargeRes.status).toBe(413);
        expect(upstreamCalls).toBe(1);

        // Stored gzip blocks add framing bytes to an otherwise valid, exactly-at-limit body.
        const framed = NodeZlib.gzipSync(smallJson.padEnd(API_MAX_BODY_BYTES), { level: 0 });
        expect(framed.byteLength).toBeGreaterThan(API_MAX_BODY_BYTES);
        const chunked = new Request(graphqlUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.token}`,
            "content-type": "application/json",
            "content-encoding": "gzip",
          },
          body: framed,
        });
        expect(chunked.headers.has("content-length")).toBe(false);
        expect((yield* runRequest(chunked, mockClient)).status).toBe(413);
        expect(upstreamCalls).toBe(1);

        // Oversized decompressed gzip payload (> 1 MiB decompressed, tiny compressed) -> 413.
        const oversizedGzip = NodeZlib.gzipSync(smallJson + " ".repeat(API_MAX_BODY_BYTES));
        expect(oversizedGzip.byteLength).toBeLessThan(API_MAX_BODY_BYTES);
        const gzipTooLargeRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
              "content-encoding": "gzip",
            },
            body: oversizedGzip,
          }),
          mockClient,
        );
        expect(gzipTooLargeRes.status).toBe(413);
        expect(upstreamCalls).toBe(1);

        // Corrupt gzip payload returns 400.
        const corruptGzipRes = yield* runRequest(
          new Request(graphqlUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
              "content-encoding": "gzip",
            },
            body: new Uint8Array([1, 2, 3]),
          }),
          mockClient,
        );
        expect(corruptGzipRes.status).toBe(400);
        expect(upstreamCalls).toBe(1);
      }),
  );

  it.effect(
    "coalesces concurrent reads, caches clean read responses, invalidates on mutations and token rotation, and never caches errors",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        yield* secrets.set(
          issueTrackerSecretName(LINEAR_KIND, null),
          encodeIssueTrackerCredential({ token: "lin_api_cache_v1", fields: {} }),
        );
        const session = yield* auth.issueSession({
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        });

        // Share a single server router instance across requests (like the live server).
        const route = yield* HttpRouter.toHttpEffect(layerHaloLinearProxyRoutes);
        const invoke = (body: object, client: HttpClient.HttpClient) => {
          const req = new Request(`https://halo.test${HALO_LINEAR_GRAPHQL_PATH}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          });
          const serverReq = HttpServerRequest.fromWeb(req);
          const withHost =
            serverReq.headers.host === undefined
              ? serverReq.modify({ headers: Headers.set(serverReq.headers, "host", "halo.test") })
              : serverReq;
          return route.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, withHost),
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.map(HttpServerResponse.toWeb),
          );
        };

        let upstreamCalls = 0;
        let nextPayload: { status: number; body: unknown } = {
          status: 200,
          body: { data: { viewer: { id: "u1", name: "Zach" } } },
        };
        let gate: Deferred.Deferred<void> | null = yield* Deferred.make<void>();
        const started = yield* Deferred.make<void>();
        const mockClient = HttpClient.make((req) =>
          Effect.gen(function* () {
            upstreamCalls += 1;
            const currentGate = gate;
            if (currentGate !== null) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(currentGate);
            }
            return HttpClientResponse.fromWeb(
              req,
              new Response(
                typeof nextPayload.body === "string"
                  ? nextPayload.body
                  : JSON.stringify(nextPayload.body),
                {
                  status: nextPayload.status,
                  headers: { "content-type": "application/json" },
                },
              ),
            );
          }),
        );

        // 1. 5 concurrent identical reads coalesce into 1 upstream request.
        const firstFiber = yield* Effect.forkChild(
          invoke(
            {
              query: "query HaloWorkspace { viewer { id name } }",
              variables: { a: 1, b: 2 },
            },
            mockClient,
          ),
        );
        yield* Deferred.await(started);
        const followerFibers = yield* Effect.forEach(Array.from({ length: 4 }), () =>
          Effect.forkChild(
            invoke(
              {
                query: "query HaloWorkspace { viewer { id name } }",
                variables: { a: 1, b: 2 },
              },
              mockClient,
            ),
          ),
        );
        // Yield once so followers register on inFlightReads before releasing the upstream gate.
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        gate = null;
        const concurrent = yield* Effect.forEach([firstFiber, ...followerFibers], Fiber.join);
        expect(upstreamCalls).toBe(1);
        for (const res of concurrent) {
          expect(res.status).toBe(200);
          expect(res.headers.get("cache-control")).toBe("private, no-store");
        }

        // 2. Canonicalized variable key order hits the short-TTL cache (0 extra upstream calls).
        const cachedHit = yield* invoke(
          {
            query: "query HaloWorkspace { viewer { id name } }",
            variables: { b: 2, a: 1 },
          },
          mockClient,
        );
        expect(cachedHit.status).toBe(200);
        expect(cachedHit.headers.get("cache-control")).toBe("private, no-store");
        expect(upstreamCalls).toBe(1);

        // 3. Explicit bypassCache skips cached entry and refreshes from upstream.
        const bypassed = yield* invoke(
          {
            query: "query HaloWorkspace { viewer { id name } }",
            variables: { a: 1, b: 2 },
            bypassCache: true,
          },
          mockClient,
        );
        expect(bypassed.status).toBe(200);
        expect(upstreamCalls).toBe(2);

        // 4. Mutation bypasses cache and invalidates cached reads immediately.
        const mutationRes = yield* invoke(
          {
            query: "mutation HaloUpdate($id:String!) { result:issueUpdate(id:$id) { success } }",
            variables: { id: "iss-1" },
          },
          mockClient,
        );
        expect(mutationRes.status).toBe(200);
        expect(upstreamCalls).toBe(3);

        const afterMutation = yield* invoke(
          {
            query: "query HaloWorkspace { viewer { id name } }",
            variables: { a: 1, b: 2 },
          },
          mockClient,
        );
        expect(afterMutation.status).toBe(200);
        expect(upstreamCalls).toBe(4);

        // 5. Rotating the stored Linear token immediately misses the previous token's cache.
        yield* secrets.set(
          issueTrackerSecretName(LINEAR_KIND, null),
          encodeIssueTrackerCredential({ token: "lin_api_cache_v2", fields: {} }),
        );
        const afterRotate = yield* invoke(
          {
            query: "query HaloWorkspace { viewer { id name } }",
            variables: { a: 1, b: 2 },
          },
          mockClient,
        );
        expect(afterRotate.status).toBe(200);
        expect(upstreamCalls).toBe(5);

        // 6. GraphQL error responses are never cached.
        nextPayload = {
          status: 200,
          body: { errors: [{ message: "transient", extensions: { code: "INTERNAL_ERROR" } }] },
        };
        yield* invoke({ query: "query HaloIssues { issues { nodes { id } } }" }, mockClient);
        yield* invoke({ query: "query HaloIssues { issues { nodes { id } } }" }, mockClient);
        expect(upstreamCalls).toBe(7);

        const issueQuery = { query: "query HaloIssues { issues { nodes { id } } }" };
        for (const body of [
          "<html>unavailable</html>",
          {},
          { data: null },
          { data: [] },
          { data: {}, errors: "failed" },
        ]) {
          nextPayload = { status: 200, body };
          const before = upstreamCalls;
          yield* invoke(issueQuery, mockClient);
          yield* invoke(issueQuery, mockClient);
          expect(upstreamCalls - before).toBe(2);
        }

        // 7. Interrupting a leader read does not cause a coalesced follower to fail with 502.
        nextPayload = {
          status: 200,
          body: { data: { issue: { id: "iss-retry" } } },
        };
        const interruptGate = yield* Deferred.make<void>();
        const interruptStarted = yield* Deferred.make<void>();
        let interruptCalls = 0;
        const retryClient = HttpClient.make((req) =>
          Effect.gen(function* () {
            interruptCalls += 1;
            if (interruptCalls === 1) {
              yield* Deferred.succeed(interruptStarted, undefined);
              yield* Deferred.await(interruptGate);
            }
            return HttpClientResponse.fromWeb(
              req,
              new Response(JSON.stringify(nextPayload.body), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }),
        );
        const abortQuery = {
          query: "query HaloIssue($id:String!) { issue(id:$id) { id } }",
          variables: { id: "iss-retry" },
        };
        const leaderFiber = yield* Effect.forkChild(invoke(abortQuery, retryClient));
        yield* Deferred.await(interruptStarted);
        const followerFiber = yield* Effect.forkChild(invoke(abortQuery, retryClient));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(leaderFiber);
        const followerRes = yield* Fiber.join(followerFiber);
        expect(followerRes.status).toBe(200);
        expect(yield* Effect.promise(() => followerRes.json())).toEqual({
          data: { issue: { id: "iss-retry" } },
        });
        expect(interruptCalls).toBe(2);

        // A forced refresh supersedes the pending read without cancelling its original caller.
        const held = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const slowClient = HttpClient.make((req) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(held, undefined);
            yield* Deferred.await(release);
            return HttpClientResponse.fromWeb(req, Response.json({ data: { revision: "old" } }));
          }),
        );
        const stale = yield* Effect.forkChild(invoke(issueQuery, slowClient));
        yield* Deferred.await(held);
        const fresh = { data: { revision: "fresh" } };
        nextPayload = { status: 200, body: fresh };
        yield* invoke({ ...issueQuery, bypassCache: true }, mockClient);
        yield* Deferred.succeed(release, undefined);
        const previous = yield* Fiber.join(stale);
        expect(yield* Effect.promise(() => previous.json())).toEqual({ data: { revision: "old" } });
        const refreshed = yield* invoke(issueQuery, mockClient);
        expect(yield* Effect.promise(() => refreshed.json())).toEqual(fresh);

        // Even a cancelled mutation may have been applied by Linear.
        const mutating = yield* Deferred.make<void>();
        const mutationClient = HttpClient.make(() =>
          Deferred.succeed(mutating, undefined).pipe(Effect.andThen(Effect.never)),
        );
        const mutation = yield* Effect.forkChild(
          invoke({ query: "mutation HaloUpdate { issueUpdate { success } }" }, mutationClient),
        );
        yield* Deferred.await(mutating);
        yield* invoke(issueQuery, mockClient);
        yield* Fiber.interrupt(mutation);
        const updated = { data: { revision: "updated" } };
        nextPayload = { status: 200, body: updated };
        const afterCancellation = yield* invoke(issueQuery, mockClient);
        expect(yield* Effect.promise(() => afterCancellation.json())).toEqual(updated);

        // Seven maximum-size responses fit in 4 Mi characters. Eight would leave no room for keys.
        yield* TestClock.adjust(60_000);
        const beforeFill = upstreamCalls;
        nextPayload = { status: 200, body: JSON.stringify(updated).padEnd(512 * 1024) };
        const workspace = (page: number) => ({
          query: "query HaloWorkspace { viewer { id } }",
          variables: { page },
        });
        yield* invoke(workspace(0), mockClient);
        yield* invoke(issueQuery, mockClient);
        for (let page = 1; page <= 5; page++) {
          yield* invoke(workspace(page), mockClient);
        }
        yield* TestClock.adjust(5_000);
        yield* invoke(workspace(6), mockClient);
        yield* invoke(workspace(0), mockClient);
        expect(upstreamCalls - beforeFill).toBe(8); // Expired issues freed space before page 0.

        yield* invoke(workspace(7), mockClient);
        yield* invoke(workspace(0), mockClient);
        expect(upstreamCalls - beforeFill).toBe(9);
        yield* invoke(workspace(1), mockClient);
        expect(upstreamCalls - beforeFill).toBe(10); // The hit on page 0 made page 1 oldest.
      }),
  );
});
