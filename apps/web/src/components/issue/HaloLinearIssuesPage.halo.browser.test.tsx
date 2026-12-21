import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "../ui/sidebar";
import { act, render } from "../../../test/render";
import {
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

function makeIssuesTestRouter(initialEntry: string) {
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
    component: HaloLinearIssuesPage,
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
