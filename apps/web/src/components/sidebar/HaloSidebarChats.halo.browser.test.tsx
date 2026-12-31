import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

vi.mock("../../state/entities", { spy: true });
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));
// Agent rows read the shell atom directly, so the test needs to write it.
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const shells = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      quietThreadShellsAtom: shells,
    },
  };
});

const environmentId = EnvironmentId.make("local");

const project: Project = {
  id: ProjectId.make("halo"),
  environmentId,
  title: "halo",
  workspaceRoot: "/projects/halo",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

const thread = (id: string, overrides: ThreadFixtureOverrides = {}) =>
  makeThreadFixture({
    environmentId,
    projectId: project.id,
    id: ThreadId.make(id),
    title: id,
    ...overrides,
  });

const chats = Array.from({ length: 8 }, (_, index) => thread(`chat-${index}`));

function setShells(shells: ReadonlyArray<EnvironmentThreadShell>) {
  appAtomRegistry.set(
    environmentThreadShells.quietThreadShellsAtom as Parameters<typeof appAtomRegistry.set>[0],
    shells,
  );
}

async function renderSidebar(threads: ReadonlyArray<EnvironmentThreadShell>) {
  vi.mocked(useProjects).mockReturnValue([project]);
  // A server config is what lets a chat count as finished.
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        environmentId,
        {
          scratchWorkspaceRoot: null,
          shellThreadFamilies: false,
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  setShells(threads);
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <SidebarProvider>
        <div className="flex w-72 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>
    </RegistryContext.Provider>,
  );
}

type Screen = Awaited<ReturnType<typeof renderSidebar>>;

const listedTitles = (screen: Screen) =>
  [...screen.container.querySelectorAll<HTMLElement>("[data-thread-item]")].map(
    (row) => /chat-\d|done|needs-input/.exec(row.textContent ?? "")?.[0],
  );

const folder = (screen: Screen) => screen.getByRole("button", { name: /^halo/ }).first();

async function organizeBy(screen: Screen, label: string) {
  await userEvent.click(screen.getByRole("button", { name: "Organize chats" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: label }));
}

describe("Halo sidebar chats", () => {
  it("lists five chats in an opened project and remembers whether it was open", async () => {
    window.localStorage.clear();
    {
      await using screen = await renderSidebar(chats);
      await expect.element(folder(screen)).toHaveAttribute("aria-expanded", "false");
      expect(listedTitles(screen)).toEqual([]);

      await userEvent.click(folder(screen));
      await expect.element(folder(screen)).toHaveAttribute("aria-expanded", "true");
      expect(listedTitles(screen)).toHaveLength(5);

      await userEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
      await vi.waitFor(() => expect(listedTitles(screen)).toHaveLength(8));
      await userEvent.click(screen.getByRole("button", { name: "Show less" }));
      await vi.waitFor(() => expect(listedTitles(screen)).toHaveLength(5));
    }
    {
      await using screen = await renderSidebar(chats);
      await expect.element(folder(screen)).toHaveAttribute("aria-expanded", "true");
      expect(listedTitles(screen)).toHaveLength(5);
      await userEvent.click(folder(screen));
      await vi.waitFor(() => expect(listedTitles(screen)).toEqual([]));
    }
    await using screen = await renderSidebar(chats);
    await expect.element(folder(screen)).toHaveAttribute("aria-expanded", "false");
  });

  it("switches between project, priority and chronological views and keeps the choice", async () => {
    window.localStorage.clear();
    const threads = [thread("chat-0"), thread("needs-input", { hasPendingUserInput: true })];
    {
      await using screen = await renderSidebar(threads);
      await expect.element(screen.getByText("Projects", { exact: true })).toBeVisible();

      await organizeBy(screen, "Priority");
      const priority = screen.getByRole("button", { name: "Priority", exact: true });
      await expect.element(priority).toHaveAttribute("aria-expanded", "true");
      expect(listedTitles(screen)).toEqual(["needs-input", "chat-0"]);

      // A closed heading stays closed.
      await userEvent.click(priority);
      await vi.waitFor(() => expect(listedTitles(screen)).toEqual(["chat-0"]));
    }
    {
      await using screen = await renderSidebar(threads);
      await expect
        .element(screen.getByRole("button", { name: "Priority", exact: true }))
        .toHaveAttribute("aria-expanded", "false");

      await organizeBy(screen, "Chronological list");
      await vi.waitFor(() => expect(listedTitles(screen)).toHaveLength(2));
      await expect
        .element(screen.getByRole("button", { name: "Priority", exact: true }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByTestId("halo-sidebar-date")).toBeVisible();
    }
    await using screen = await renderSidebar(threads);
    await expect.element(screen.getByTestId("halo-sidebar-date")).toBeVisible();
  });

  it("keeps finished chats behind History", async () => {
    window.localStorage.clear();
    window.localStorage.setItem("halo.sidebar.v1", '{"organization":"chronological"}');
    await using screen = await renderSidebar([
      thread("chat-0"),
      thread("done", {
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    const history = screen.getByTestId("halo-sidebar-history");
    await expect.element(history).toHaveAttribute("aria-expanded", "false");
    expect(listedTitles(screen)).toEqual(["chat-0"]);
    await userEvent.click(history);
    await vi.waitFor(() => expect(listedTitles(screen)).toEqual(["chat-0", "done"]));
    await userEvent.click(history);
    await vi.waitFor(() => expect(listedTitles(screen)).toEqual(["chat-0"]));
  });

  it("leaves selected chats that a closed section hides out of the bulk menu", async () => {
    window.localStorage.clear();
    window.localStorage.setItem("halo.sidebar.v1", '{"organization":"priority"}');
    using stack = new DisposableStack();
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(selection.clearSelection);
    await using screen = await renderSidebar([
      thread("chat-0"),
      thread("needs-input", { hasPendingUserInput: true }),
    ]);
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    for (const title of ["chat-0", "needs-input"]) {
      await userEvent.click(screen.getByText(title, { exact: true }), { modifiers: [modifier] });
    }
    expect(useThreadSelectionStore.getState().selectedThreadKeys.size).toBe(2);
    await userEvent.click(screen.getByRole("button", { name: "Priority", exact: true }));
    await vi.waitFor(() => expect(listedTitles(screen)).toEqual(["chat-0"]));
    await userEvent.click(screen.getByText("chat-0", { exact: true }), { button: "right" });
    await expect.element(page.getByText("Delete (1)", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  });

  it("lists scheduled threads in Automations, including finished runs", async () => {
    window.localStorage.clear();
    window.localStorage.setItem("halo.sidebar.v1", '{"organization":"chronological"}');
    const settled = {
      settledOverride: "settled" as const,
      settledAt: "2026-01-01T00:00:00.000Z",
    };
    const automated = (thread: EnvironmentThreadShell) => ({
      ...thread,
      source: { ...thread.source, automationThread: true },
    });
    await using screen = await renderSidebar([
      thread("chat-0"),
      thread("chat-1", settled),
      automated(thread("chat-2")),
      automated(thread("done", settled)),
    ]);

    const history = screen.getByTestId("halo-sidebar-history");
    const automations = screen.getByRole("button", { name: "Automations", exact: true });
    await expect.element(automations).toHaveAttribute("aria-expanded", "false");
    expect(listedTitles(screen)).toEqual(["chat-0"]);
    await userEvent.click(history);
    expect(listedTitles(screen)).toEqual(["chat-0", "chat-1"]);
    await userEvent.click(automations);
    await expect.element(automations).toHaveAttribute("aria-expanded", "true");
    expect(listedTitles(screen)).toEqual(["chat-0", "chat-1", "chat-2", "done"]);
  });

  it("shows a running agent under its chat until it finishes", async () => {
    window.localStorage.clear();
    window.localStorage.setItem("halo.sidebar.v1", '{"organization":"chronological"}');
    const parent = thread("chat-0");
    const agent = thread("agent", {
      title: "Audit the sidebar",
      remoteWorking: true,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    await using screen = await renderSidebar([parent, agent]);
    const row = screen.getByRole("button", { name: "Agent Audit the sidebar, in chat-0, Working" });
    await expect.element(row).toBeVisible();
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await userEvent.click(row);
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "agent" }) }),
    );

    await act(() => setShells([parent, { ...agent, remoteWorking: false }]));
    await expect.element(screen.getByTestId("halo-sidebar-agent")).not.toBeInTheDocument();
  });
});
