import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "../ui/sidebar";
import { act, render } from "../../../test/render";
import { LinearFailure, type LinearClient, type LinearWorkspace } from "./haloLinearApi.halo";
import {
  HaloLinearConnectedList,
  HaloLinearIssuesPage,
  initialHaloIssuesViewState,
  reconcileHaloIssuesViewState,
  setManualHaloIssuesViewMode,
  trackerSelectionKey,
} from "./HaloLinearIssuesPage.halo";
import type { IssuesSearch } from "./IssuesPage";
import { issuesSearchFromUrl } from "./issuesSearch.logic";

const PLAIN_SEARCH: IssuesSearch = { who: "all", status: "open" };
const UNBOUND_LINEAR_SEARCH: IssuesSearch = { who: "all", status: "open", tracker: "linear" };
const GITHUB_LINK_SEARCH: IssuesSearch = {
  who: "all",
  status: "open",
  selectedEnvironmentId: EnvironmentId.make("env-1"),
  selectedProjectId: ProjectId.make("proj-1"),
  tracker: "github",
  scope: "owner/repo",
  key: "7",
};
const BOUND_LINEAR_LINK_SEARCH: IssuesSearch = {
  who: "all",
  status: "open",
  selectedEnvironmentId: EnvironmentId.make("env-1"),
  selectedProjectId: ProjectId.make("proj-1"),
  selectedHost: "linear.app",
  tracker: "linear",
  scope: "ENG",
  key: "ENG-42",
};

function makeIssuesTestRouter(
  initialEntry: string,
  component: () => React.ReactNode = HaloLinearIssuesPage,
) {
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const chatLayout = createRoute({
    getParentRoute: () => rootRoute,
    id: "/_chat",
    component: Outlet,
  });
  const issuesRoute = createRoute({
    getParentRoute: () => chatLayout,
    path: "/issues",
    validateSearch: issuesSearchFromUrl,
    component,
  });
  const routeTree = rootRoute.addChildren([chatLayout.addChildren([issuesRoute])]);
  const history = createMemoryHistory({ initialEntries: [initialEntry] });
  return {
    history,
    router: createRouter({ routeTree, history }),
  };
}

describe("HaloLinearIssuesPage view state", () => {
  it("distinguishes unbound Linear from tracker links and bound Linear links", () => {
    expect(trackerSelectionKey(PLAIN_SEARCH)).toBeNull();
    expect(trackerSelectionKey(UNBOUND_LINEAR_SEARCH)).toBeNull();
    expect(trackerSelectionKey(GITHUB_LINK_SEARCH)).not.toBeNull();
    expect(trackerSelectionKey(BOUND_LINEAR_LINK_SEARCH)).not.toBeNull();
  });

  it("handles in-place links, back/forward history, and manual switching", () => {
    let state = initialHaloIssuesViewState(PLAIN_SEARCH);
    expect(state.viewMode).toBe("linear");

    // In-place GitHub link switches to Trackers, then Back returns to Linear, Forward to Trackers.
    state = reconcileHaloIssuesViewState(state, GITHUB_LINK_SEARCH);
    expect(state.viewMode).toBe("trackers");
    state = reconcileHaloIssuesViewState(state, PLAIN_SEARCH);
    expect(state.viewMode).toBe("linear");
    state = reconcileHaloIssuesViewState(state, BOUND_LINEAR_LINK_SEARCH);
    expect(state.viewMode).toBe("trackers");
    state = reconcileHaloIssuesViewState(state, PLAIN_SEARCH);
    expect(state.viewMode).toBe("linear");

    // Manual switch to Trackers persists when filters change or a tracker selection is cleared.
    state = setManualHaloIssuesViewMode(state, "trackers");
    expect(state.viewMode).toBe("trackers");
    state = reconcileHaloIssuesViewState(state, { ...PLAIN_SEARCH, who: "assigned" });
    expect(state.viewMode).toBe("trackers");
    state = reconcileHaloIssuesViewState(state, GITHUB_LINK_SEARCH);
    expect(state.viewMode).toBe("trackers");
    state = reconcileHaloIssuesViewState(state, PLAIN_SEARCH);
    expect(state.viewMode).toBe("trackers");
  });
});

describe("HaloLinearIssuesPage", () => {
  it("switches to Trackers for in-place GitHub and bound Linear links and follows history Back/Forward", async () => {
    const { router, history } = makeIssuesTestRouter("/issues");
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    const linearToggle = screen.getByRole("button", { name: "Linear" });
    const trackersToggle = screen.getByRole("button", { name: "Trackers" });
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    // In-place GitHub tracker link while already mounted on /issues.
    await act(async () => {
      await router.navigate({ to: "/issues", search: GITHUB_LINK_SEARCH });
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    // Browser Back returns to Linear.
    await act(() => {
      history.back();
    });
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    // In-place bound Linear issue link switches to Trackers.
    await act(async () => {
      await router.navigate({ to: "/issues", search: BOUND_LINEAR_LINK_SEARCH });
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    // Browser Back returns to Linear; Forward reopens bound Linear link in Trackers.
    await act(() => {
      history.back();
    });
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    await act(() => {
      history.forward();
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");
  });

  it("opens directly in Trackers for a bound Linear link and preserves manual switching", async () => {
    const { router } = makeIssuesTestRouter(
      "/issues?selectedEnvironmentId=env-1&selectedProjectId=proj-1&selectedHost=linear.app&tracker=linear&scope=ENG&key=ENG-42",
    );
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    const linearToggle = screen.getByRole("button", { name: "Linear" });
    const trackersToggle = screen.getByRole("button", { name: "Trackers" });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    // Manually switching to Linear stays in Linear when non-selection filters update.
    await userEvent.click(linearToggle);
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      await router.navigate({
        to: "/issues",
        search: { ...BOUND_LINEAR_LINK_SEARCH, who: "assigned" },
      });
    });
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    // A new in-place tracker link still switches back to Trackers.
    await act(async () => {
      await router.navigate({ to: "/issues", search: GITHUB_LINK_SEARCH });
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    // Returning to plain /issues goes back to preferred Linear mode, then manual switch to Trackers persists.
    await act(async () => {
      await router.navigate({ to: "/issues", search: PLAIN_SEARCH });
    });
    await expect.element(linearToggle).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(trackersToggle);
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      await router.navigate({ to: "/issues", search: GITHUB_LINK_SEARCH });
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      await router.navigate({ to: "/issues", search: PLAIN_SEARCH });
    });
    await expect.element(trackersToggle).toHaveAttribute("aria-pressed", "true");
  });
});

const TEAM = { id: "team-1", key: "HAL", name: "Halo" };
const SUMMARY = {
  id: "iss-1",
  identifier: "HAL-42",
  title: "Fix the composer",
  updatedAt: "2026-12-20T00:00:00.000Z",
  priority: 2,
  team: TEAM,
  state: { id: "todo", name: "Todo", type: "unstarted", color: "#aaaaaa", position: 1, team: TEAM },
  project: null,
  assignee: null,
  archivedAt: null,
};
const WORKSPACE: LinearWorkspace = {
  viewer: { id: "user-1", name: "Zach" },
  organization: { id: "org-1", name: "Columbus Labs" },
  teams: [TEAM],
  projects: [],
  users: [],
  states: [SUMMARY.state],
  labels: [],
};
const NO_MORE_PAGES = { hasNextPage: false, endCursor: null };

async function renderList() {
  const workspace = Promise.withResolvers<LinearWorkspace>();
  const api: LinearClient = {
    status: vi.fn(async () => ({ connected: true })),
    verify: vi.fn(async () => WORKSPACE),
    workspace: vi.fn(() => workspace.promise),
    list: vi.fn(async () => ({ nodes: [SUMMARY], pageInfo: NO_MORE_PAGES })),
    detail: vi.fn(async () => ({
      ...SUMMARY,
      description: "",
      labelIds: [],
      dueDate: null,
      url: "https://linear.app/halo/issue/HAL-42",
    })),
    comments: vi.fn(async () => ({ nodes: [], pageInfo: NO_MORE_PAGES })),
    create: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    comment: vi.fn(async () => undefined),
    lifecycle: vi.fn(async () => undefined),
  };
  const onDisconnectedByServer = vi.fn();
  const { router } = makeIssuesTestRouter("/issues", () => (
    <HaloLinearConnectedList
      api={api}
      environmentId={EnvironmentId.make("env-1")}
      connectionsData={null}
      onRequestDisconnect={() => {}}
      onDisconnectedByServer={onDisconnectedByServer}
    />
  ));
  await router.load();
  const screen = await render(<RouterProvider router={router} />, { router: false });
  return { screen, api, workspace, onDisconnectedByServer };
}

describe("HaloLinearConnectedList", () => {
  it("shows issues and opens one while the filter lists are still loading", async () => {
    const { screen, api, workspace } = await renderList();
    await using _ = screen;

    await userEvent.click(screen.getByRole("button", { name: /Fix the composer/ }));
    await expect.element(screen.getByRole("complementary", { name: "HAL-42" })).toBeVisible();
    await expect.element(screen.getByLabelText("Issue title")).not.toBeInTheDocument();

    await act(async () => workspace.resolve(WORKSPACE));
    await expect.element(screen.getByLabelText("Issue title")).toHaveValue("Fix the composer");
    expect(api.workspace).toHaveBeenCalledTimes(1);
  });

  it("refreshes the current filter when an earlier save finishes", async () => {
    const { screen, api, workspace } = await renderList();
    await using _ = screen;
    await act(async () => workspace.resolve(WORKSPACE));
    await userEvent.click(screen.getByRole("button", { name: /Fix the composer/ }));
    const save = Promise.withResolvers<undefined>();
    vi.mocked(api.update).mockReturnValueOnce(save.promise);
    await userEvent.type(screen.getByLabelText("Issue title"), " today");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(api.update).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Mine" }));
    await act(async () => save.resolve(undefined));
    expect(vi.mocked(api.list).mock.calls.map(([filters]) => filters.assignee)).toEqual([
      "",
      WORKSPACE.viewer.id,
      WORKSPACE.viewer.id,
    ]);
    await expect.element(screen.getByRole("button", { name: "Refresh issues" })).toBeEnabled();
  });

  it("refreshes issue order after a confirmed comment even when its payload is absent and comments cannot reload", async () => {
    const { screen, api, workspace } = await renderList();
    await using _ = screen;
    await act(async () => workspace.resolve(WORKSPACE));
    await userEvent.click(screen.getByRole("button", { name: /Fix the composer/ }));
    const input = screen.getByLabelText("Add comment");
    await userEvent.type(input, "Posted once");
    vi.mocked(api.comments).mockRejectedValueOnce(new LinearFailure("request"));
    vi.mocked(api.list).mockResolvedValueOnce({
      nodes: [{ ...SUMMARY, title: "Latest from Linear" }],
      pageInfo: NO_MORE_PAGES,
    });
    const post = screen.getByRole("button", { name: "Post comment" });
    await userEvent.click(post);
    await expect.element(screen.getByRole("button", { name: /Latest from Linear/ })).toBeVisible();
    await expect
      .element(screen.getByText("Couldn’t reach Linear right now. Try again."))
      .toBeVisible();
    await expect.element(input).toHaveValue("");
    await expect.element(post).toBeDisabled();
    expect(api.comment).toHaveBeenCalledOnce();
  });

  it("keeps the issues and shows the error when the filter lists fail", async () => {
    const { screen, workspace, onDisconnectedByServer } = await renderList();
    await using _ = screen;
    const row = screen.getByRole("button", { name: /Fix the composer/ });
    await expect.element(row).toBeVisible();

    await act(async () => workspace.reject(new LinearFailure("request")));
    await expect
      .element(screen.getByText("Couldn’t reach Linear right now. Try again."))
      .toBeVisible();
    await expect.element(row).toBeVisible();
    expect(onDisconnectedByServer).not.toHaveBeenCalled();
  });

  it("reports a server disconnect from the filter lists", async () => {
    const { screen, workspace, onDisconnectedByServer } = await renderList();
    await using _ = screen;
    await expect.element(screen.getByRole("button", { name: /Fix the composer/ })).toBeVisible();

    await act(async () => workspace.reject(new LinearFailure("disconnected")));
    expect(onDisconnectedByServer).toHaveBeenCalledTimes(1);
  });

  it("ignores a disconnect that arrives after the page is left", async () => {
    const { screen, workspace, onDisconnectedByServer } = await renderList();
    await using _ = screen;
    await expect.element(screen.getByRole("button", { name: /Fix the composer/ })).toBeVisible();

    await screen.unmount();
    await act(async () => workspace.reject(new LinearFailure("disconnected")));
    expect(onDisconnectedByServer).not.toHaveBeenCalled();
  });
});
