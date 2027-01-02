// Halo's copy of the Sidebar.search.browser.test.tsx cases that count the listed rows. Halo's project
// folders start closed, so these use the chronological view, and Halo's header adds "Organize chats"
// between Projects and the search field.
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import { HALO_SIDEBAR_STORAGE_KEY } from "~/components/sidebar/haloSidebarPreferences.halo";
import { useSearchQueryHistoryStore } from "~/searchQueryHistoryStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const first = threadWithHistory("search-first", 1);
const second = threadWithHistory("search-second", 1);

// Mounts the whole app on the second thread with `history` as the saved recent searches.
// Each test mounts its own app: one long flow overran the per-test timeout on slow CI runners.
async function openSearchApp(history: ReadonlyArray<string> = []) {
  await using stack = new AsyncDisposableStack();
  const searchHistory = useSearchQueryHistoryStore.getState();
  searchHistory.clear();
  for (const query of history) searchHistory.remember(query);
  stack.use(installFakeEnvironment([first, second]));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  window.localStorage.setItem(
    HALO_SIDEBAR_STORAGE_KEY,
    JSON.stringify({ organization: "chronological" }),
  );
  await page.viewport(1400, 900);
  const screen = stack.use(await openApp(`/${ENVIRONMENT_ID}/${second.id}`));
  await vi.waitFor(() => {
    expect(screen.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  return {
    app: stack.move(),
    router: screen.router,
    search: screen.getByRole("combobox", { name: "Search threads" }),
    results: screen.getByRole("listbox", { name: "Thread search results" }),
    recent: screen.getByRole("listbox", { name: "Recent searches" }),
    clearHistory: screen.getByRole("button", { name: "Clear search history" }),
    clearSearch: screen.getByRole("button", { name: "Clear thread search" }),
    threads: screen.getByTestId("sidebar-row-slim"),
  };
}

it("keeps the search after opening a result and lists every chat once cleared", async () => {
  const { app, router, search, results, clearSearch, threads } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  // The mounted second row moves up, and a click on it must use its new place and query.
  await userEvent.fill(search, "search-second");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await results.getByRole("option", { name: new RegExp(second.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  expect(useSearchQueryHistoryStore.getState().queries[0]).toBe("search-second");

  await clearSearch.click();
  await expect.element(search).toHaveValue("");
  await expect.element(threads).toHaveLength(2);
});

it("opens and clears recent searches without hiding the chats on focus", async () => {
  const { app, search, results, recent, clearSearch, clearHistory, threads } = await openSearchApp([
    "search-",
  ]);
  await using _app = app;
  await expect.element(recent).not.toBeInTheDocument();

  // Tabbing through the empty field leaves the threads in the Tab order.
  page.getByRole("combobox", { name: "Projects" }).element().focus();
  await userEvent.tab({ shift: true });
  await userEvent.tab({ shift: true });
  await expect.element(search).toHaveFocus();
  await expect.element(threads).toHaveLength(2);
  // The date heading is the last stop before the first chat.
  await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}");
  await expect.element(threads.first()).toHaveFocus();

  await search.click();
  const saved = recent.getByRole("option", { name: "search-", exact: true });
  await expect.element(saved).toBeVisible();
  await userEvent.fill(search, "no matching thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(threads).toHaveLength(2);
  await search.click();
  await expect.element(recent.getByRole("option", { name: "no matching thread" })).toBeVisible();
  await saved.click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await clearSearch.click();
  await expect.element(threads).toHaveLength(2);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(saved).toHaveLength(1);
  await userEvent.keyboard("{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.fill(search, "s");
  await userEvent.keyboard("{Backspace}");
  await expect.element(search).toHaveValue("");
  await expect.element(threads).toHaveLength(2);
  await search.click();
  await expect.element(saved).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  await clearHistory.click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(recent).not.toBeInTheDocument();
});
