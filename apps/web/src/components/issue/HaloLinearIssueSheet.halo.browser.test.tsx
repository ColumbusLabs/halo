import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  initialFilters,
  LinearFailure,
  type LinearClient,
  type LinearDetail,
  type LinearIssue,
  type LinearWorkspace,
} from "./haloLinearApi.halo";
import { HaloLinearIssueSheet } from "./HaloLinearIssueSheet.halo";

const TEAM = { id: "team-1", key: "HAL", name: "Halo" } as const;
const STATE_TODO = {
  id: "state-todo",
  name: "Todo",
  type: "unstarted",
  color: "#aaaaaa",
  position: 1,
  team: { id: TEAM.id, name: TEAM.name },
} as const;
const STATE_DONE = {
  id: "state-done",
  name: "Done",
  type: "completed",
  color: "#00aa55",
  position: 2,
  team: { id: TEAM.id, name: TEAM.name },
} as const;

const WORKSPACE: LinearWorkspace = {
  viewer: { id: "user-1", name: "Zach" },
  organization: { id: "org-1", name: "Columbus Labs" },
  teams: [TEAM],
  projects: [
    { id: "proj-1", name: "Halo Web", teams: { nodes: [{ id: TEAM.id, name: TEAM.name }] } },
  ],
  users: [{ id: "user-1", name: "Zach" }],
  states: [STATE_TODO, STATE_DONE],
  labels: [{ id: "lbl-1", name: "Bug", team: { id: TEAM.id, name: TEAM.name } }],
};

function makeDetail(overrides: Partial<LinearDetail> = {}): LinearDetail {
  return {
    id: "iss-1",
    identifier: "HAL-42",
    title: "Original title",
    description: "Original description",
    updatedAt: "2026-12-20T00:00:00.000Z",
    priority: 2,
    team: TEAM,
    state: STATE_TODO,
    project: null,
    assignee: null,
    archivedAt: null,
    labelIds: [],
    dueDate: null,
    url: "https://linear.app/halo/issue/HAL-42",
    ...overrides,
  };
}

function makeSummary(detail: LinearDetail): LinearIssue {
  return {
    id: detail.id,
    identifier: detail.identifier,
    title: detail.title,
    updatedAt: detail.updatedAt,
    priority: detail.priority,
    team: detail.team,
    state: detail.state,
    project: detail.project,
    assignee: detail.assignee,
    archivedAt: detail.archivedAt,
  };
}

function makeMockApi(initial: LinearDetail) {
  let serverDetail = initial;
  const updateCalls: Array<{ original: LinearDetail; input: object }> = [];
  const api: LinearClient = {
    status: vi.fn(async () => ({ connected: true })),
    verify: vi.fn(async () => ({
      viewer: WORKSPACE.viewer,
      organization: WORKSPACE.organization,
    })),
    workspace: vi.fn(async () => WORKSPACE),
    list: vi.fn(async () => ({
      nodes: [makeSummary(serverDetail)],
      pageInfo: { hasNextPage: false, endCursor: null },
    })),
    detail: vi.fn(async () => serverDetail),
    comments: vi.fn(async () => ({
      nodes: [],
      pageInfo: { hasNextPage: false, endCursor: null },
    })),
    create: vi.fn(async () => undefined),
    update: vi.fn(async (original: LinearDetail, input: object) => {
      updateCalls.push({ original, input });
      if (
        serverDetail.updatedAt !== original.updatedAt &&
        (serverDetail.title !== original.title ||
          (serverDetail.description ?? "") !== (original.description ?? "") ||
          serverDetail.state.id !== original.state.id ||
          serverDetail.project?.id !== original.project?.id ||
          serverDetail.priority !== original.priority ||
          serverDetail.assignee?.id !== original.assignee?.id ||
          serverDetail.dueDate !== original.dueDate ||
          serverDetail.archivedAt !== original.archivedAt)
      ) {
        throw new LinearFailure("conflict");
      }
      const patch = input as { title?: string; description?: string };
      serverDetail = {
        ...serverDetail,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        updatedAt: `2026-12-20T00:00:0${updateCalls.length}.000Z`,
      };
    }),
    comment: vi.fn(async () => undefined),
    lifecycle: vi.fn(async () => undefined),
  };

  return {
    api,
    updateCalls,
    getServerDetail: () => serverDetail,
    setServerDetail: (next: LinearDetail) => {
      serverDetail = next;
    },
  };
}

describe("HaloLinearIssueSheet", () => {
  it("rebases saved detail and start-chat context so sequential saves succeed without losing draft comments", async () => {
    const initial = makeDetail();
    const mock = makeMockApi(initial);
    const onStartChat = vi.fn();
    const onSaved = vi.fn();

    await using screen = await render(
      <HaloLinearIssueSheet
        api={mock.api}
        workspace={WORKSPACE}
        filters={initialFilters}
        issue={makeSummary(initial)}
        onStartChat={onStartChat}
        onSaved={onSaved}
        onClose={vi.fn()}
      />,
    );

    const titleInput = screen.getByLabelText("Issue title");
    const commentInput = screen.getByLabelText("Add comment");
    const saveButton = screen.getByRole("button", { name: "Save changes" });
    await expect.element(titleInput).toHaveValue("Original title");
    await expect.element(saveButton).toBeDisabled();

    // Type a draft comment that must survive saving issue fields.
    await userEvent.type(commentInput, "Draft comment in progress");
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "First saved title");
    await expect.element(saveButton).toBeEnabled();

    await userEvent.click(saveButton);
    await expect.element(saveButton).toBeDisabled();
    await expect.element(commentInput).toHaveValue("Draft comment in progress");

    // Start chat uses the newly rebased saved detail, not the stale initial snapshot.
    await userEvent.click(screen.getByRole("button", { name: "Start chat" }));
    expect(onStartChat).toHaveBeenCalledTimes(1);
    expect(onStartChat.mock.calls[0]?.[0]).toMatchObject({
      id: "iss-1",
      title: "First saved title",
      updatedAt: "2026-12-20T00:00:01.000Z",
    });

    // A second save uses the rebased updatedAt and succeeds without a false conflict.
    const descriptionInput = screen.getByLabelText("Issue description");
    await userEvent.clear(descriptionInput);
    await userEvent.type(descriptionInput, "Second saved description");
    await userEvent.click(saveButton);
    await expect.element(saveButton).toBeDisabled();

    expect(mock.updateCalls).toHaveLength(2);
    expect(mock.updateCalls[1]?.original).toMatchObject({
      title: "First saved title",
      updatedAt: "2026-12-20T00:00:01.000Z",
    });
    expect(mock.getServerDetail()).toMatchObject({
      title: "First saved title",
      description: "Second saved description",
    });
  });

  it("reconciles a posted comment with concurrent replies and the server's new page boundary", async () => {
    const detail = makeDetail();
    const { api } = makeMockApi(detail);
    const created = { id: "local", body: "Mine", createdAt: detail.updatedAt, user: null };
    vi.mocked(api.comment).mockResolvedValueOnce(created);
    await using screen = await render(
      <HaloLinearIssueSheet
        api={api}
        workspace={WORKSPACE}
        filters={initialFilters}
        issue={makeSummary(detail)}
        onClose={vi.fn()}
      />,
    );
    await userEvent.type(screen.getByLabelText("Add comment"), created.body);
    vi.mocked(api.comments)
      .mockResolvedValueOnce({
        nodes: [{ ...created, id: "other", body: "Another reply" }, created],
        pageInfo: { hasNextPage: true, endCursor: "next" },
      })
      .mockResolvedValueOnce({
        nodes: [{ ...created, id: "older", body: "Earlier reply" }],
        pageInfo: { hasNextPage: false, endCursor: null },
      });
    await userEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await expect.element(screen.getByText("Another reply")).toBeVisible();
    await expect.element(screen.getByText("Mine", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more comments" }));
    expect(api.comments).toHaveBeenLastCalledWith(detail.id, "next");
    await expect.element(screen.getByText("Earlier reply")).toBeVisible();
  });

  it("preserves real conflicts and does not clobber concurrent remote edits observed after save", async () => {
    const initial = makeDetail();
    const mock = makeMockApi(initial);
    const originalUpdate = mock.api.update;
    let firstUpdate = true;

    mock.api.update = vi.fn(async (original: LinearDetail, input: object) => {
      await originalUpdate(original, input);
      if (firstUpdate) {
        firstUpdate = false;
        // Simulate another client concurrently editing description right after our save.
        mock.setServerDetail({
          ...mock.getServerDetail(),
          description: "Edited concurrently by teammate",
          updatedAt: "2026-12-20T00:05:00.000Z",
        });
      }
    });

    const onStartChat = vi.fn();
    await using screen = await render(
      <HaloLinearIssueSheet
        api={mock.api}
        workspace={WORKSPACE}
        filters={initialFilters}
        issue={makeSummary(initial)}
        onStartChat={onStartChat}
        onClose={vi.fn()}
      />,
    );

    const titleInput = screen.getByLabelText("Issue title");
    const descriptionInput = screen.getByLabelText("Issue description");
    const saveButton = screen.getByRole("button", { name: "Save changes" });

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "My saved title");
    await userEvent.click(saveButton);
    await expect.element(saveButton).toBeDisabled();

    // Form description was not clobbered, and Start chat reflects our saved title.
    await expect.element(descriptionInput).toHaveValue("Original description");
    await userEvent.click(screen.getByRole("button", { name: "Start chat" }));
    expect(onStartChat.mock.calls[0]?.[0]).toMatchObject({ title: "My saved title" });

    // A subsequent edit must still trigger a real conflict instead of silently overwriting the teammate's edit.
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "Follow-up title");
    await userEvent.click(saveButton);

    await expect
      .element(
        screen.getByText(
          "This issue changed in Linear since you opened it. Reopen to review the latest version.",
        ),
      )
      .toBeVisible();
    expect(mock.getServerDetail().description).toBe("Edited concurrently by teammate");
    await expect.element(titleInput).toHaveValue("Follow-up title");
  });

  it("does not clobber unsaved edits when the parent rerenders with a refreshed issue snapshot for the same id", async () => {
    const initial = makeDetail();
    const mock = makeMockApi(initial);

    const ui = (issue: LinearIssue) => (
      <HaloLinearIssueSheet
        api={mock.api}
        workspace={WORKSPACE}
        filters={initialFilters}
        issue={issue}
        onClose={vi.fn()}
      />
    );

    await using screen = await render(ui(makeSummary(initial)));
    const titleInput = screen.getByLabelText("Issue title");
    await expect.element(titleInput).toHaveValue("Original title");

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "Unsaved concurrent local edit");

    // Parent list refresh passes a new object reference for the same issue id.
    await screen.rerender(
      ui({
        ...makeSummary(initial),
        updatedAt: "2026-12-20T00:02:00.000Z",
      }),
    );

    await expect.element(titleInput).toHaveValue("Unsaved concurrent local edit");
  });
});
