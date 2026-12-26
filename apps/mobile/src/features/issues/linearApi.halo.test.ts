import { describe, expect, it, vi } from "vite-plus/test";
import {
  clearLinearWorkspaceCache,
  linearClient,
  initialFilters,
  issueFilter,
  operations,
} from "./linearApi.halo";

const team = { id: "t", name: "Mobile", key: "MOB" };
const issue = {
  id: "1",
  identifier: "MOB-1",
  team,
  title: "Sync",
  priority: 1,
  state: { id: "s", name: "Ready", team, type: "unstarted", position: 1, color: "#123456" },
  project: null,
  assignee: null,
  archivedAt: null,
  updatedAt: "2026-12-11",
  description: null,
  labelIds: [],
  dueDate: null,
  url: "https://linear.app/example/issue/MOB-1",
};
const response = (data: unknown) => Response.json({ data });

describe("Halo Linear", () => {
  it("scopes identifier search, priority zero, and project filters on the server", () => {
    const filter = issueFilter(
      { ...initialFilters, project: "p", priority: "0", assignee: "u" },
      "mob-1",
    );
    expect(filter).toMatchObject({
      project: { id: { eq: "p" } },
      assignee: { id: { eq: "u" } },
      priority: { eq: 0 },
      state: { type: { nin: ["completed", "canceled"] } },
    });
    expect(filter.or).toContainEqual({ team: { key: { eq: "MOB" } }, number: { eq: 1 } });
  });
  it("reads only Linear and carries server filters to the next page", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ issues: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } } }),
      );
    const page = await linearClient("test-key", send).list(
      { ...initialFilters, status: "archived" },
      "",
      "cursor",
    );
    expect(send).toHaveBeenCalledWith(
      "https://api.linear.app/graphql",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "test-key" }) }),
    );
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body)).variables).toMatchObject({
      archived: true,
      after: "cursor",
      filter: { archivedAt: { null: false } },
    });
    expect(page.nodes[0]?.identifier).toBe("MOB-1");
  });
  it("confirms creation, comments and lifecycle actions against the selected issue", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => response({ result: { success: true } }));
    const api = linearClient("test-key", send);
    const input = { teamId: team.id, title: "Plan", priority: 2, projectId: "p" };
    await api.create(input);
    await api.comment(issue.id, "Ready");
    await api.lifecycle(issue.id, "archive");
    await api.lifecycle(issue.id, "restore");
    await api.lifecycle(issue.id, "trash");
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { query: operations.create, variables: { input } },
      { query: operations.comment, variables: { input: { issueId: issue.id, body: "Ready" } } },
      ...[operations.archive, operations.restore, operations.trash].map((query) => ({
        query,
        variables: { id: issue.id },
      })),
    ]);
  });
  it("does not overwrite a newer issue", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ issue: { ...issue, title: "External edit", updatedAt: "newer" } }),
      );
    await expect(
      linearClient("test-key", send).update(issue, { title: "Edit" }),
    ).rejects.toMatchObject({ reason: "conflict" });
    expect(send).toHaveBeenCalledOnce();
  });
  it("sends only changed fields and requires confirmed success", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ issue }))
      .mockResolvedValueOnce(response({ result: { success: false } }));
    await expect(
      linearClient("test-key", send).update(issue, { projectId: null }),
    ).rejects.toMatchObject({ reason: "request" });
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toEqual({
      query: operations.update,
      variables: { id: "1", input: { projectId: null } },
    });
  });
  it("rejects partial GraphQL errors without exposing the response", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: { result: { success: true } },
        errors: [{ message: "secret", extensions: { code: "FORBIDDEN" } }],
      }),
    );
    await expect(linearClient("test-key", send).comment("1", "Hi")).rejects.toMatchObject({
      reason: "access",
    });
  });

  it("publishes only the current workspace across clients sharing a token and retries failed reads", async () => {
    const empty = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    const workspace = (id: string) =>
      response({
        viewer: { id, name: id },
        organization: { id, name: id },
        teams: empty,
        projects: empty,
        users: empty,
        workflowStates: empty,
        issueLabels: empty,
      });
    const stale = Promise.withResolvers<Response>();
    const cleared = Promise.withResolvers<Response>();
    using send = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected request"))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(workspace("fresh"))
      .mockReturnValueOnce(cleared.promise)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(workspace("retry"));
    const first = linearClient("saved");
    const second = linearClient("saved");
    const pending = first.workspace();
    const forced = second.workspace({ force: true });
    const joined = first.workspace();
    expect((await joined).viewer.id).toBe("fresh");
    expect(await forced).toEqual(await joined);
    stale.resolve(workspace("stale"));
    await pending;
    expect(first.peekWorkspace()?.viewer.id).toBe("fresh");
    expect(send).toHaveBeenCalledTimes(2);

    const detached = first.workspace({ force: true });
    clearLinearWorkspaceCache();
    await expect(second.workspace()).rejects.toMatchObject({ reason: "request" });
    cleared.resolve(workspace("detached"));
    await detached;
    expect(first.peekWorkspace()).toBeUndefined();
    expect((await second.workspace()).viewer.id).toBe("retry");
    first.clearCache();
    expect(second.peekWorkspace()).toBeUndefined();
  });

  it("batches workspace into one query and loads issue detail with comments in one query", async () => {
    const noMore = { hasNextPage: false, endCursor: null };
    const send = vi.fn<typeof fetch>(async (_input, init) => {
      const { query } = JSON.parse(String(init?.body ?? "{}")) as { query: string };
      if (query.includes("HaloWorkspace")) {
        return response({
          viewer: { id: "u", name: "Zach" },
          organization: { id: "o", name: "Halo" },
          teams: { nodes: [team], pageInfo: noMore },
          projects: { nodes: [], pageInfo: noMore },
          users: { nodes: [{ id: "u", name: "Zach" }], pageInfo: noMore },
          workflowStates: { nodes: [issue.state], pageInfo: noMore },
          issueLabels: { nodes: [], pageInfo: noMore },
        });
      }
      return response({
        issue: {
          ...issue,
          comments: {
            nodes: [
              { id: "c1", body: "Hello", createdAt: "2026-12-11", user: { id: "u", name: "Zach" } },
            ],
            pageInfo: noMore,
          },
        },
      });
    });
    const api = linearClient("test-key", send);
    const ws = await api.workspace();
    expect(ws.teams).toEqual([team]);
    expect(send).toHaveBeenCalledTimes(1);

    const opened = await api.detailWithComments(issue.id);
    expect(opened.detail.identifier).toBe("MOB-1");
    expect(opened.comments.nodes).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
