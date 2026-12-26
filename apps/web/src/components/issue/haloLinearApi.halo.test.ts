import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import * as primaryTarget from "../../environments/primary/target";
import {
  HALO_LINEAR_GRAPHQL_PATH,
  HALO_LINEAR_STATUS_PATH,
  haloLinearClient,
  initialFilters,
  issueFilter,
  LinearFailure,
  type LinearDetail,
} from "./haloLinearApi.halo";

const encodeAuthInvalid = Schema.encodeSync(Schema.toCodecJson(EnvironmentAuthInvalidError));
const ENV_ID = EnvironmentId.make("env-halo-linear");
const FIXED_EXPIRY_MS = 1_800_000_000_000;

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
  return new Headers(headers).get(name);
}

function makeRemoteAuthService(
  authorizeDpopHttp: RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]["authorizeDpopHttp"],
) {
  const unexpected = () => Effect.die(new Error("unexpected remote auth call"));
  return RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
    authorizeBearer: unexpected,
    authorizeDpop: unexpected,
    authorizeDirectDpop: unexpected,
    authorizeDirectDpopHttp: unexpected,
    authorizeDpopHttp,
    rememberCheckedDescriptor: () => Effect.void,
    renewDpopBeforeExpiry: () => Effect.void,
  });
}

describe("issueFilter", () => {
  it("builds filters for open status, team, unassigned, priority, and identifier search", () => {
    expect(
      issueFilter(
        {
          ...initialFilters,
          team: "team-1",
          project: "none",
          assignee: "none",
          label: "lbl-1",
          priority: "2",
          status: "open",
        },
        "ENG-42",
      ),
    ).toEqual({
      team: { id: { eq: "team-1" } },
      project: { null: true },
      assignee: { null: true },
      labels: { some: { id: { eq: "lbl-1" } } },
      priority: { eq: 2 },
      state: { type: { nin: ["completed", "canceled"] } },
      or: [
        { title: { containsIgnoreCase: "ENG-42" } },
        { description: { containsIgnoreCase: "ENG-42" } },
        { team: { key: { eq: "ENG" } }, number: { eq: 42 } },
      ],
    });
  });

  it("supports archived status filter and specific workflow state id", () => {
    expect(issueFilter({ ...initialFilters, status: "archived" }, "")).toEqual({
      archivedAt: { null: false },
    });
    expect(issueFilter({ ...initialFilters, status: "state-in-progress" }, "")).toEqual({
      state: { id: { eq: "state-in-progress" } },
    });
  });
});

describe("haloLinearClient", () => {
  it("routes requests through the server proxy endpoint instead of api.linear.app", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith(HALO_LINEAR_STATUS_PATH)) {
        return Response.json({ connected: true });
      }
      return Response.json({
        data: {
          viewer: { id: "u1", name: "Zach" },
          organization: { id: "org1", name: "Columbus Labs" },
        },
      });
    });

    const client = haloLinearClient({
      graphqlUrl: `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
      statusUrl: `https://halo.local${HALO_LINEAR_STATUS_PATH}`,
      send,
    });

    expect(await client.status()).toEqual({ connected: true });
    expect(await client.verify()).toEqual({
      viewer: { id: "u1", name: "Zach" },
      organization: { id: "org1", name: "Columbus Labs" },
    });

    expect(calls.map((call) => call.url)).toEqual([
      `https://halo.local${HALO_LINEAR_STATUS_PATH}`,
      `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
    ]);
    // Never sends a Linear API key from the browser.
    const graphqlHeaders = calls[1]?.init?.headers as Record<string, string> | undefined;
    expect(graphqlHeaders?.Authorization).toBeUndefined();
  });

  it("maps 404, 401, and 429 proxy responses to typed LinearFailure reasons", async () => {
    const makeClient = (status: number) =>
      haloLinearClient({
        graphqlUrl: `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
        send: async () => Response.json({ error: "fail" }, { status }),
      });

    await expect(makeClient(404).verify()).rejects.toEqual(new LinearFailure("disconnected"));
    await expect(makeClient(401).verify()).rejects.toEqual(new LinearFailure("access"));
    await expect(makeClient(429).verify()).rejects.toEqual(new LinearFailure("rate"));
  });

  it("detects concurrent edits during update and raises LinearFailure('conflict')", async () => {
    const original: LinearDetail = {
      id: "iss-1",
      identifier: "HAL-1",
      title: "Original title",
      description: "Old desc",
      updatedAt: "2026-12-19T00:00:00.000Z",
      priority: 2,
      team: { id: "t1", key: "HAL", name: "Halo" },
      state: {
        id: "st1",
        name: "Todo",
        type: "unstarted",
        color: "#ccc",
        position: 1,
        team: { id: "t1", name: "Halo" },
      },
      project: null,
      assignee: null,
      archivedAt: null,
      labelIds: [],
      dueDate: null,
      url: "https://linear.app/halo/issue/HAL-1",
    };

    const send = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: {
          issue: {
            ...original,
            title: "Edited elsewhere",
            updatedAt: "2026-12-19T01:00:00.000Z",
          },
        },
      }),
    );

    const client = haloLinearClient({
      graphqlUrl: `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
      send,
    });

    await expect(client.update(original, { title: "My edit" })).rejects.toEqual(
      new LinearFailure("conflict"),
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("uses cookie credentials through the authenticated environment HTTP path", async () => {
    const target = new PrimaryConnectionTarget({
      environmentId: ENV_ID,
      label: "Local",
      httpBaseUrl: "https://cookie.halo.test",
      wsBaseUrl: "wss://cookie.halo.test/ws",
    });
    const prepared: PreparedConnection = {
      environmentId: ENV_ID,
      label: "Local",
      httpBaseUrl: "https://cookie.halo.test",
      socketUrl: "wss://cookie.halo.test/ws",
      httpAuthorization: null,
      target,
    };

    const seen: Array<{
      url: string;
      method: string;
      auth: string | null;
      credentials: RequestCredentials | undefined;
    }> = [];
    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push({
        url,
        method: init?.method ?? (input instanceof Request ? input.method : "GET"),
        auth: headerValue(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
          "authorization",
        ),
        credentials: init?.credentials,
      });
      if (url.endsWith(HALO_LINEAR_STATUS_PATH)) {
        return Response.json({ connected: true });
      }
      return Response.json({
        data: {
          viewer: { id: "u1", name: "Zach" },
          organization: { id: "org1", name: "Halo" },
        },
      });
    });

    const client = haloLinearClient({ environmentId: ENV_ID, prepared, send });
    expect(await client.status()).toEqual({ connected: true });
    expect(await client.verify()).toEqual({
      viewer: { id: "u1", name: "Zach" },
      organization: { id: "org1", name: "Halo" },
    });

    expect(seen).toEqual([
      {
        url: `https://cookie.halo.test${HALO_LINEAR_STATUS_PATH}`,
        method: "GET",
        auth: null,
        credentials: "include",
      },
      {
        url: `https://cookie.halo.test${HALO_LINEAR_GRAPHQL_PATH}`,
        method: "POST",
        auth: null,
        credentials: "include",
      },
    ]);
  });

  it("uses bearer headers with omitted cookies through the authenticated environment HTTP path", async () => {
    const prepared: PreparedConnection = {
      environmentId: ENV_ID,
      label: "Remote",
      httpBaseUrl: "https://bearer.halo.test",
      socketUrl: "wss://bearer.halo.test/ws",
      httpAuthorization: { _tag: "Bearer", token: "bearer-secret-token" },
      target: new BearerConnectionTarget({
        environmentId: ENV_ID,
        label: "Remote",
        connectionId: "conn-1",
      }),
    };

    const seen: Array<{
      url: string;
      auth: string | null;
      credentials: RequestCredentials | undefined;
    }> = [];
    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push({
        url,
        auth: headerValue(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
          "authorization",
        ),
        credentials: init?.credentials,
      });
      if (url.endsWith(HALO_LINEAR_STATUS_PATH)) {
        return Response.json({ connected: true });
      }
      return Response.json({
        data: {
          viewer: { id: "u1", name: "Zach" },
          organization: { id: "org1", name: "Halo" },
        },
      });
    });

    const client = haloLinearClient({ environmentId: ENV_ID, prepared, send });
    expect(await client.status()).toEqual({ connected: true });
    expect(await client.verify()).toEqual({
      viewer: { id: "u1", name: "Zach" },
      organization: { id: "org1", name: "Halo" },
    });

    expect(seen).toEqual([
      {
        url: `https://bearer.halo.test${HALO_LINEAR_STATUS_PATH}`,
        auth: "Bearer bearer-secret-token",
        credentials: "omit",
      },
      {
        url: `https://bearer.halo.test${HALO_LINEAR_GRAPHQL_PATH}`,
        auth: "Bearer bearer-secret-token",
        credentials: "omit",
      },
    ]);
  });

  it("signs DPoP proofs and refreshes expired DPoP credentials for status and GraphQL", async () => {
    const relayTarget = new RelayConnectionTarget({
      environmentId: ENV_ID,
      label: "Relay Mac",
    });
    const prepared: PreparedConnection = {
      environmentId: ENV_ID,
      label: "Relay Mac",
      httpBaseUrl: "https://relay-old.halo.test",
      socketUrl: "wss://relay-old.halo.test/ws",
      httpAuthorization: {
        _tag: "Dpop",
        accessToken: "stale-access-token",
        expiresAtEpochMs: FIXED_EXPIRY_MS,
      },
      target: relayTarget,
    };

    const authRequests: Array<{ readonly rejectedAccessToken?: string }> = [];
    const proofInputs: Array<{ readonly method: string; readonly url: string }> = [];
    let proofCounter = 0;

    const environmentLayer = Layer.mergeAll(
      Layer.succeed(
        ManagedRelay.ManagedRelayDpopSigner,
        ManagedRelay.ManagedRelayDpopSigner.of({
          thumbprint: Effect.succeed("thumb-1"),
          createProof: (input) =>
            Effect.sync(() => {
              proofInputs.push({ method: input.method, url: input.url });
              return `proof-${++proofCounter}-${input.accessToken ?? "none"}`;
            }),
        }),
      ),
      Layer.succeed(
        RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
        makeRemoteAuthService((input) => {
          authRequests.push(
            input.rejectedAccessToken === undefined
              ? {}
              : { rejectedAccessToken: input.rejectedAccessToken },
          );
          const refreshed = input.rejectedAccessToken !== undefined;
          return Effect.succeed({
            environmentId: ENV_ID,
            label: "Relay Mac",
            httpBaseUrl: refreshed ? "https://relay-new.halo.test" : "https://relay-old.halo.test",
            httpAuthorization: {
              _tag: "Dpop" as const,
              accessToken: refreshed ? "fresh-access-token" : "stale-access-token",
              expiresAtEpochMs: FIXED_EXPIRY_MS,
            },
          });
        }),
      ),
    );

    const seen: Array<{
      url: string;
      method: string;
      auth: string | null;
      dpop: string | null;
      credentials: RequestCredentials | undefined;
    }> = [];
    let statusAttempts = 0;
    let graphqlAttempts = 0;

    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers = init?.headers ?? (input instanceof Request ? input.headers : undefined);
      seen.push({
        url,
        method: init?.method ?? (input instanceof Request ? input.method : "GET"),
        auth: headerValue(headers, "authorization"),
        dpop: headerValue(headers, "dpop"),
        credentials: init?.credentials,
      });

      if (url.endsWith(HALO_LINEAR_STATUS_PATH)) {
        statusAttempts += 1;
        if (statusAttempts === 1) {
          return Response.json(
            encodeAuthInvalid(
              new EnvironmentAuthInvalidError({
                code: "auth_invalid",
                reason: "invalid_credential",
                traceId: "trace-1",
              }),
            ),
            { status: 401 },
          );
        }
        return Response.json({ connected: true });
      }

      graphqlAttempts += 1;
      if (graphqlAttempts === 1) {
        return Response.json(
          encodeAuthInvalid(
            new EnvironmentAuthInvalidError({
              code: "auth_invalid",
              reason: "invalid_credential",
              traceId: "trace-2",
            }),
          ),
          { status: 401 },
        );
      }
      return Response.json({
        data: {
          viewer: { id: "u1", name: "Zach" },
          organization: { id: "org1", name: "Halo" },
        },
      });
    });

    const client = haloLinearClient({
      environmentId: ENV_ID,
      prepared,
      send,
      environmentLayer,
    });

    expect(await client.status()).toEqual({ connected: true });
    expect(await client.verify()).toEqual({
      viewer: { id: "u1", name: "Zach" },
      organization: { id: "org1", name: "Halo" },
    });

    expect(authRequests).toEqual([
      {},
      { rejectedAccessToken: "stale-access-token" },
      {},
      { rejectedAccessToken: "stale-access-token" },
    ]);
    expect(seen).toEqual([
      {
        url: `https://relay-old.halo.test${HALO_LINEAR_STATUS_PATH}`,
        method: "GET",
        auth: "DPoP stale-access-token",
        dpop: "proof-1-stale-access-token",
        credentials: "omit",
      },
      {
        url: `https://relay-new.halo.test${HALO_LINEAR_STATUS_PATH}`,
        method: "GET",
        auth: "DPoP fresh-access-token",
        dpop: "proof-2-fresh-access-token",
        credentials: "omit",
      },
      {
        url: `https://relay-old.halo.test${HALO_LINEAR_GRAPHQL_PATH}`,
        method: "POST",
        auth: "DPoP stale-access-token",
        dpop: "proof-3-stale-access-token",
        credentials: "omit",
      },
      {
        url: `https://relay-new.halo.test${HALO_LINEAR_GRAPHQL_PATH}`,
        method: "POST",
        auth: "DPoP fresh-access-token",
        dpop: "proof-4-fresh-access-token",
        credentials: "omit",
      },
    ]);
    expect(proofInputs).toEqual([
      { method: "GET", url: `https://relay-old.halo.test${HALO_LINEAR_STATUS_PATH}` },
      { method: "GET", url: `https://relay-new.halo.test${HALO_LINEAR_STATUS_PATH}` },
      { method: "POST", url: `https://relay-old.halo.test${HALO_LINEAR_GRAPHQL_PATH}` },
      { method: "POST", url: `https://relay-new.halo.test${HALO_LINEAR_GRAPHQL_PATH}` },
    ]);
  });

  it("does not trigger DPoP refresh when upstream Linear itself returns a non-environment 401", async () => {
    const relayTarget = new RelayConnectionTarget({
      environmentId: ENV_ID,
      label: "Relay Mac",
    });
    const prepared: PreparedConnection = {
      environmentId: ENV_ID,
      label: "Relay Mac",
      httpBaseUrl: "https://relay.halo.test",
      socketUrl: "wss://relay.halo.test/ws",
      httpAuthorization: {
        _tag: "Dpop",
        accessToken: "valid-env-token",
        expiresAtEpochMs: FIXED_EXPIRY_MS,
      },
      target: relayTarget,
    };

    let authorizeCalls = 0;
    const environmentLayer = Layer.mergeAll(
      Layer.succeed(
        ManagedRelay.ManagedRelayDpopSigner,
        ManagedRelay.ManagedRelayDpopSigner.of({
          thumbprint: Effect.succeed("thumb-1"),
          createProof: () => Effect.succeed("proof-1"),
        }),
      ),
      Layer.succeed(
        RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
        makeRemoteAuthService(() => {
          authorizeCalls += 1;
          return Effect.succeed({
            environmentId: ENV_ID,
            label: "Relay Mac",
            httpBaseUrl: "https://relay.halo.test",
            httpAuthorization: {
              _tag: "Dpop" as const,
              accessToken: "valid-env-token",
              expiresAtEpochMs: FIXED_EXPIRY_MS,
            },
          });
        }),
      ),
    );

    const send = vi.fn<typeof fetch>(async () =>
      Response.json(
        { errors: [{ extensions: { code: "AUTHENTICATION_ERROR" } }] },
        { status: 401 },
      ),
    );

    const client = haloLinearClient({
      environmentId: ENV_ID,
      prepared,
      send,
      environmentLayer,
    });

    await expect(client.verify()).rejects.toEqual(new LinearFailure("access"));
    expect(authorizeCalls).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("batches workspace metadata into one GraphQL query and only paginates collections with more pages", async () => {
    const queries: string[] = [];
    const send = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        query: string;
        variables?: { after?: string | null };
      };
      queries.push(body.query);
      if (body.query.includes("HaloWorkspace")) {
        return Response.json({
          data: {
            viewer: { id: "u1", name: "Zach" },
            organization: { id: "org1", name: "Halo" },
            teams: {
              nodes: [{ id: "t1", key: "HAL", name: "Halo" }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
            projects: {
              nodes: [{ id: "p1", name: "Beta", teams: { nodes: [{ id: "t1", name: "Halo" }] } }],
              pageInfo: { hasNextPage: true, endCursor: "cursor-p1" },
            },
            users: {
              nodes: [{ id: "u1", name: "Zach" }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
            workflowStates: {
              nodes: [
                {
                  id: "s1",
                  name: "Todo",
                  type: "unstarted",
                  color: "#ccc",
                  position: 1,
                  team: { id: "t1", name: "Halo" },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
            issueLabels: {
              nodes: [{ id: "l1", name: "Bug", team: null }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      }
      expect(body.query).toContain("items:projects");
      expect(body.variables?.after).toBe("cursor-p1");
      return Response.json({
        data: {
          items: {
            nodes: [{ id: "p2", name: "Alpha", teams: { nodes: [{ id: "t1", name: "Halo" }] } }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    });

    const client = haloLinearClient({
      graphqlUrl: `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
      send,
    });
    const ws = await client.workspace();
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("HaloWorkspace");
    expect(ws.projects.map((p) => p.name)).toEqual(["Alpha", "Beta"]);
  });

  it("loads issue detail and comments in one query and returns mutation payloads directly", async () => {
    const baseDetail: LinearDetail = {
      id: "iss-1",
      identifier: "HAL-1",
      title: "Original",
      description: "Desc",
      updatedAt: "2026-12-19T00:00:00.000Z",
      priority: 2,
      team: { id: "t1", key: "HAL", name: "Halo" },
      state: {
        id: "st1",
        name: "Todo",
        type: "unstarted",
        color: "#ccc",
        position: 1,
        team: { id: "t1", name: "Halo" },
      },
      project: null,
      assignee: null,
      archivedAt: null,
      labelIds: [],
      dueDate: null,
      url: "https://linear.app/halo/issue/HAL-1",
    };
    const bodies: Array<{ query: string; bypassCache?: boolean }> = [];
    const send = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        query: string;
        bypassCache?: boolean;
      };
      bodies.push(body);
      if (body.query.includes("HaloIssueWithComments")) {
        return Response.json({
          data: {
            issue: {
              ...baseDetail,
              comments: {
                nodes: [
                  {
                    id: "c1",
                    body: "First",
                    createdAt: "2026-12-19T00:05:00.000Z",
                    user: { id: "u1", name: "Zach" },
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        });
      }
      if (body.query.includes("HaloIssue(")) {
        return Response.json({ data: { issue: baseDetail } });
      }
      if (body.query.includes("HaloUpdate")) {
        return Response.json({
          data: {
            result: {
              success: true,
              issue: { ...baseDetail, title: "Updated", updatedAt: "2026-12-19T01:00:00.000Z" },
            },
          },
        });
      }
      return Response.json({
        data: {
          result: {
            success: true,
            comment: {
              id: "c2",
              body: "Second",
              createdAt: "2026-12-19T02:00:00.000Z",
              user: { id: "u1", name: "Zach" },
            },
          },
        },
      });
    });

    const client = haloLinearClient({
      graphqlUrl: `https://halo.local${HALO_LINEAR_GRAPHQL_PATH}`,
      send,
    });
    const combined = await client.detailWithComments!("iss-1");
    expect(combined.detail.identifier).toBe("HAL-1");
    expect(combined.comments.nodes).toHaveLength(1);

    const updated = await client.update(baseDetail, { title: "Updated" });
    expect(updated?.title).toBe("Updated");
    expect(bodies[1]?.bypassCache).toBe(true);

    const createdComment = await client.comment("iss-1", "Second");
    expect(createdComment?.id).toBe("c2");
    expect(bodies).toHaveLength(4);
  });

  it("isolates workspace reads by visit and supersedes pending reads on refresh and disconnect", async () => {
    const empty = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    const workspace = (id: string) =>
      Response.json({
        data: {
          viewer: { id, name: id },
          organization: { id, name: id },
          teams: empty,
          projects: empty,
          users: empty,
          workflowStates: empty,
          issueLabels: empty,
        },
      });
    const stale = Promise.withResolvers<Response>();
    const fresh = Promise.withResolvers<Response>();
    using _url = vi
      .spyOn(primaryTarget, "resolvePrimaryEnvironmentHttpUrl")
      .mockReturnValue("https://halo.local/graphql");
    using send = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected request"))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise)
      .mockResolvedValueOnce(workspace("other"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(workspace("retry"));
    const options = { environmentId: ENV_ID, prepared: null };
    const client = haloLinearClient(options);
    const first = client.workspace();
    const forced = client.workspace({ force: true });
    stale.resolve(workspace("stale"));
    await first;
    const joined = client.workspace();
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body)).bypassCache).toBe(true);
    expect((await haloLinearClient(options).workspace()).viewer.id).toBe("other");
    client.clearCache?.();
    await expect(client.workspace()).rejects.toMatchObject({ reason: "request" });
    fresh.resolve(workspace("fresh"));
    expect((await joined).viewer.id).toBe("fresh");
    expect(await forced).toEqual(await joined);
    expect((await client.workspace()).viewer.id).toBe("retry");
  });
});
