import { describe, expect, it, vi } from "vite-plus/test";

import {
  HALO_LINEAR_GRAPHQL_PATH,
  HALO_LINEAR_STATUS_PATH,
  haloLinearClient,
  initialFilters,
  issueFilter,
  LinearFailure,
  type LinearDetail,
} from "./haloLinearApi.halo";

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
});
