import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  IssueTrackerKind,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts/issue";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import appCss from "~/index.css?inline";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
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

const CONNECTED: IssueTrackerConnection = {
  tracker: IssueTrackerKind.make("linear"),
  displayName: "Linear",
  host: "linear.app",
  scopeNoun: "team",
  credential: { label: "Personal API key", helpUrl: null },
  connected: true,
  account: "Zach",
  workspace: "halo",
  detail: null,
  scopes: [],
};

function connections(connection: IssueTrackerConnection, timestamp: number) {
  return AsyncResult.success<IssueTrackerConnectionList, Error>(
    { trackers: [connection], bindings: {} },
    { timestamp },
  );
}

async function renderSession(initial = CONNECTED) {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1280, 800);
  const registry = stack.adopt(AtomRegistry.make(), (value) => value.dispose());
  stack.use(
    vi.spyOn(primaryEnvironmentIdAtom, "read").mockReturnValue(EnvironmentId.make("env-1")),
  );
  const query = Atom.make<AsyncResult.AsyncResult<IssueTrackerConnectionList, Error>>(
    connections(initial, 1),
  );
  stack.use(vi.spyOn(issueTrackerEnvironment, "connections").mockReturnValue(query));
  const refresh = stack.use(vi.spyOn(registry, "refresh"));
  const list = vi.fn(() =>
    Response.json({ data: { issues: { nodes: [SUMMARY], pageInfo: NO_MORE_PAGES } } }),
  );
  const status = vi.fn(async () => Response.json({ connected: false }));
  const empty = { nodes: [], pageInfo: NO_MORE_PAGES };
  const verify = vi.fn(async () => Response.json({ data: WORKSPACE }));
  const workspace = vi.fn(async () =>
    Response.json({
      data: {
        ...WORKSPACE,
        teams: { ...empty, nodes: [TEAM] },
        users: empty,
        projects: empty,
        workflowStates: { ...empty, nodes: [SUMMARY.state] },
        issueLabels: empty,
      },
    }),
  );
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/status")) return status();
      const body = String(init?.body);
      if (body.includes("HaloIssues")) return list();
      if (body.includes("HaloViewer")) return verify();
      if (body.includes("HaloWorkspace")) return workspace();
      return Response.json({
        data: {
          issue: {
            ...SUMMARY,
            description: "",
            dueDate: null,
            labelIds: [],
            url: "",
            comments: empty,
          },
        },
      });
    }),
  );
  const { router } = makeIssuesTestRouter("/issues");
  await router.load();
  const screen = stack.use(
    await render(
      <RegistryContext value={registry}>
        <style>{appCss}</style>
        <RouterProvider router={router} />
      </RegistryContext>,
      { router: false },
    ),
  );
  const publish = (next: AsyncResult.AsyncResult<IssueTrackerConnectionList, Error>) =>
    act(() => registry.set(query, next));
  return {
    screen,
    list,
    status,
    workspace,
    verify,
    publish,
    query,
    registry,
    refresh,
    cleanup: stack.move(),
  };
}

describe("Linear account discovery", () => {
  it("keeps a draft and filters through a failed probe, then resets for a different default account", async () => {
    const { screen, publish, cleanup } = await renderSession();
    await using _ = cleanup;
    const row = screen.getByRole("button", { name: /Fix the composer/ });
    const title = screen.getByLabelText("Issue title");
    const search = screen.getByLabelText("Search Linear issues");
    await userEvent.click(row);
    await userEvent.fill(title, "Unsaved draft");
    await userEvent.fill(search, "composer");
    await publish(
      connections({ ...CONNECTED, account: null, workspace: undefined, detail: "Offline" }, 2),
    );
    await expect.element(title).toHaveValue("Unsaved draft");
    await publish(connections(CONNECTED, 3));
    await expect.element(title).toHaveValue("Unsaved draft");
    await expect.element(search).toHaveValue("composer");

    await publish(connections({ ...CONNECTED, account: "Someone else" }, 4));
    await expect.element(title).not.toBeInTheDocument();
    await expect.element(search).toHaveValue("");
    await expect.element(row).toBeVisible();
  });

  it.each(["same", "viewer", "organization", "retry"] as const)(
    "reconciles an initially unknown account when the proxy reports %s identity",
    async (change) => {
      const { screen, list, verify, publish, cleanup } = await renderSession({
        ...CONNECTED,
        account: null,
        workspace: undefined,
        detail: "Offline",
      });
      await using _ = cleanup;
      const row = screen.getByRole("button", { name: /Fix the composer/ });
      const title = screen.getByLabelText("Issue title");
      await userEvent.click(row);
      await userEvent.fill(title, "Unsaved draft");
      const check = Promise.withResolvers<Response>();
      verify.mockReturnValueOnce(check.promise);
      await publish(connections(CONNECTED, 2));
      expect(verify).toHaveBeenCalledOnce();
      await expect.element(row).not.toBeInTheDocument();
      const same = change === "same" || change === "retry";
      const next = same
        ? WORKSPACE
        : { ...WORKSPACE, [change]: { ...WORKSPACE[change], id: "other" } };
      if (change === "retry") {
        await act(() => check.resolve(new Response(null, { status: 500 })));
        await userEvent.click(page.getByRole("button", { name: "Refresh issues" }));
      } else {
        await act(() => check.resolve(Response.json({ data: next })));
      }
      await expect.element(row).toBeVisible();
      if (same) {
        await expect.element(title).toHaveValue("Unsaved draft");
        expect(list).toHaveBeenCalledOnce();
      } else {
        await expect.element(title).not.toBeInTheDocument();
        expect(list).toHaveBeenCalledTimes(2);
      }
    },
  );

  it("recovers from a proxy 404 after discovery and bounds automatic retries for persistent 404s", async () => {
    const { screen, list, workspace, publish, refresh, query, cleanup } = await renderSession();
    await using _ = cleanup;
    const row = screen.getByRole("button", { name: /Fix the composer/ });
    const token = screen.getByLabelText("Linear personal API key");
    await expect.element(row).toBeVisible();
    list.mockReturnValueOnce(new Response(null, { status: 404 }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
    await expect.element(token).toBeVisible();
    expect(refresh).toHaveBeenCalledWith(query);
    await publish(AsyncResult.waiting(connections(CONNECTED, 1)));
    await expect.element(token).toBeVisible();
    workspace.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await publish(connections(CONNECTED, 2));
    await expect.element(row).toBeVisible();
    list.mockImplementation(() => new Response(null, { status: 404 }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
    await expect.element(token).toBeVisible();
    await publish(connections(CONNECTED, 3));
    await expect.element(token).toBeVisible();
    expect(list).toHaveBeenCalledTimes(5);
    expect(refresh.mock.calls.filter(([atom]) => atom === query)).toHaveLength(2);
  });

  it.each([true, false])(
    "keeps Connect busy through discovery and handles proxy connected=%s",
    async (connected) => {
      const disconnected = { ...CONNECTED, connected: false, account: null };
      const { screen, list, status, publish, registry, query, cleanup } =
        await renderSession(disconnected);
      await using _ = cleanup;
      using connect = vi.spyOn(issueTrackerEnvironment.connect, "run").mockImplementation(() =>
        Effect.sync(() => {
          registry.set(query, AsyncResult.waiting(registry.get(query)));
          return CONNECTED;
        }),
      );
      const token = screen.getByLabelText("Linear personal API key");
      const submit = screen.getByRole("button", { name: /Connect Linear/ });
      await userEvent.fill(token, "test-key");
      await userEvent.click(submit);
      await expect.element(screen.getByRole("status", { name: "Loading" })).toBeVisible();
      await expect.element(token).toBeDisabled();
      expect(list).not.toHaveBeenCalled();
      const fallback = Promise.withResolvers<Response>();
      status.mockReturnValueOnce(fallback.promise);
      await publish(AsyncResult.fail(new Error("Account discovery unavailable")));
      await expect.element(token).toBeDisabled();
      await expect.element(screen.getByText("Could not connect Linear.")).not.toBeInTheDocument();
      await act(() => fallback.resolve(Response.json({ connected })));
      if (connected) {
        await expect
          .element(screen.getByRole("button", { name: /Fix the composer/ }))
          .toBeVisible();
        expect(connect).toHaveBeenCalledOnce();
        expect(list).toHaveBeenCalledOnce();
        return;
      }
      await expect.element(token).toBeEnabled();
      await expect.element(screen.getByText("Could not connect Linear.")).toBeVisible();
      const stale = Promise.withResolvers<Response>();
      status.mockReturnValueOnce(stale.promise);
      await publish(connections(disconnected, 2));
      await userEvent.fill(token, "retry-key");
      await userEvent.click(submit);
      await act(() => stale.resolve(Response.json({ connected: true })));
      await expect.element(token).toBeDisabled();
      expect(list).not.toHaveBeenCalled();
      await publish(connections(CONNECTED, 3));
      await expect.element(screen.getByRole("button", { name: /Fix the composer/ })).toBeVisible();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(list).toHaveBeenCalledOnce();
    },
  );
});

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
