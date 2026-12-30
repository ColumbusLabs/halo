// Halo's copy of ThreadNotificationCoordinator.badge.browser.test.ts: a notification is titled with
// the chat, and says what happened in its body. See threadNotificationText.halo.ts and vite.halo.ts.
import type { AnyRouter } from "@tanstack/react-router";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopThreadNotification,
  DesktopThreadNotificationEvent,
} from "@t3tools/contracts/ipc";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { RELEASED_COMPLETION_GRACE_MS } from "./ThreadNotificationCoordinator.logic";

class TestApprovalError extends Schema.TaggedError<TestApprovalError>()("TestApprovalError", {
  message: Schema.String,
}) {}

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  onlyWhenNeeded: false,
  toast: vi.fn(),
  closeToast: vi.fn(),
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  sound: vi.fn(),
  unlock: vi.fn(),
  badge: vi.fn(),
  respondToApproval: vi.fn(),
  respondToApprovalRun: null as null | ((value: unknown) => Effect.Effect<void, TestApprovalError>),
  settingsListeners: new Set<() => void>(),
  reply: null as string | null,
  replyHandler: null as null | ((present: (reply: string | null) => void) => void),
}));
// The reply is read from the server; tests may capture the callback to simulate a delayed response.
vi.mock(import("../state/haloLatestReply.halo"), () => ({
  haloWithLatestReply: (_registry, _environmentId, _threadId, present) => {
    if (state.replyHandler) {
      state.replyHandler(present);
      return;
    }
    present(state.reply);
  },
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.toast as never,
      close: state.closeToast as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: string) => shellAtom(id)) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      // Read lazily: the factory runs before this module's own bindings exist.
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
      get hiddenThreadKeysAtom() {
        return hiddenThreadKeysAtom as never;
      },
      get anyEnvironmentHidingAtom() {
        return anyEnvironmentHidingAtom as never;
      },
      get threadRefsAtom() {
        return threadRefsAtom as never;
      },
    },
    threadEnvironment: {
      ...actual.threadEnvironment,
      respondToApproval: {
        label: "test:respond-to-approval",
        run: (_registry: unknown, value: unknown) =>
          Effect.suspend(() => {
            state.respondToApproval(value);
            return state.respondToApprovalRun ? state.respondToApprovalRun(value) : Effect.void;
          }),
      } as never,
    },
  };
});
vi.mock(import("../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      get projectsAtom() {
        return projectsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((id: string) => notificationConfigAtom(id)) as never,
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  isClientSettingsHydrated: () => true,
  subscribeClientSettingsHydration: () => () => undefined,
  subscribeClientSettings: ((listener: () => void) => {
    state.settingsListeners.add(listener);
    return () => state.settingsListeners.delete(listener);
  }) as never,
  getClientSettings: (() => ({
    notificationMode: state.mode,
    inAppNotificationsEnabled: state.inApp,
    notificationsOnlyWhenNeeded: state.onlyWhenNeeded,
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: state.unlock,
  setNotificationBadge: state.badge,
}));

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { useUiStateStore } from "../uiStateStore";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";

let registry: AtomRegistry.AtomRegistry;
const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>([]);
const notificationConfigAtom = Atom.family((_id: string) =>
  Atom.make<{ settings: { haloAutomationNotifications: boolean } } | null>(null),
);
const noRequestsAtom = Atom.make(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
const hiddenThreadKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
const anyEnvironmentHidingAtom = Atom.make<boolean>(false);
const threadRefsAtom = Atom.make<
  ReadonlyArray<{ readonly environmentId: string; readonly threadId: string }>
>([]);
const projectsAtom = Atom.make(
  ["project", "other"].map((id) => ({
    id,
    environmentId: "one",
    title: id,
    workspaceRoot: `/repo/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-09-13T07:00:00.000Z",
    updatedAt: "2026-09-13T07:00:00.000Z",
    scripts: [],
  })),
);
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  title: "Test thread",
  archivedAt: null as string | null,
  deletedAt: null as string | null,
  lastVisitedAt: null as string | null,
  snoozedAt: null as string | null,
  snoozedUntil: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingRequestId: "request-1",
  automationThread: false,
  latestRunAutomation: false,
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function toV2ThreadShell(input: typeof thread) {
  const latestTurn = input.latestTurn;
  return {
    id: input.id,
    projectId: "project",
    title: input.title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: input.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    automationThread: input.automationThread,
    latestRunAutomation: input.latestRunAutomation,
    latestRunId: latestTurn.turnId,
    activeRunId: null,
    status:
      latestTurn.state === "completed"
        ? "completed"
        : latestTurn.state === "error" || input.session?.status === "error"
          ? "failed"
          : "running",
    pendingRuntimeRequest: input.hasPendingUserInput
      ? { id: input.pendingRequestId, kind: "user_input", createdAt: SHELL_NOW }
      : input.hasPendingApprovals
        ? { id: input.pendingRequestId, kind: "command", createdAt: SHELL_NOW }
        : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    latestRunRequestedAt: SHELL_NOW,
    latestRunStartedAt: SHELL_NOW,
    latestRunCompletedAt: latestTurn.completedAt
      ? DateTime.makeUnsafe(latestTurn.completedAt)
      : undefined,
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    snoozedAt: input.snoozedAt ? DateTime.makeUnsafe(input.snoozedAt) : null,
    snoozedUntil: input.snoozedUntil ? DateTime.makeUnsafe(input.snoozedUntil) : null,
    lastVisitedAt: input.lastVisitedAt ? DateTime.makeUnsafe(input.lastVisitedAt) : null,
    deletedAt: input.deletedAt ? DateTime.makeUnsafe(input.deletedAt) : null,
  };
}

function shell(overrides: Partial<typeof thread> = {}, ...others: Partial<typeof thread>[]) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) =>
        toV2ThreadShell({ ...thread, ...override }),
      ),
    }),
  };
}
// The mocked modules read `state` and the focus flags, so every test resets them before
// starting the service.
function setup() {
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  state.mode = "notifications";
  state.inApp = false;
  state.onlyWhenNeeded = false;
  state.reply = null;
  state.replyHandler = null;
  state.respondToApprovalRun = null;
  state.settingsListeners.clear();
  const unfiltered = { sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] };
  useUiStateStore.setState(unfiltered);
  stack.defer(() => useUiStateStore.setState(unfiltered));
  registry.set(environmentIdsAtom, ["one", "two"]);
  registry.set(hiddenThreadKeysAtom, new Set<string>());
  registry.set(anyEnvironmentHidingAtom, false);
  registry.set(threadRefsAtom, []);
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const routeListeners = new Set<() => void>();
  const route = { params: {} as Record<string, string> };
  const router = {
    state: { matches: [route] },
    navigate: state.navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;
  let stopCoordinator: (() => void) | null = null;
  return {
    start: () => {
      const stop = startThreadNotifications(testRegistry, router);
      stopCoordinator = stop;
      stack.defer(() => {
        stopCoordinator?.();
        stopCoordinator = null;
      });
    },
    stop: () => {
      stopCoordinator?.();
      stopCoordinator = null;
    },
    setEnvironmentIds: (ids: ReadonlyArray<string>) => testRegistry.set(environmentIdsAtom, ids),
    setHiddenThreadKeys: (keys: ReadonlySet<string>) =>
      testRegistry.set(hiddenThreadKeysAtom, keys),
    setHidingState: (
      hiding: boolean,
      refs: ReadonlyArray<{ readonly environmentId: string; readonly threadId: string }>,
    ) => {
      testRegistry.set(threadRefsAtom, refs);
      testRegistry.set(anyEnvironmentHidingAtom, hiding);
    },
    openThread: (environmentId: string, threadId: string) => {
      route.params = { environmentId, threadId };
      for (const listener of routeListeners) listener();
    },
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    installDesktopBridges: (options: {
      readonly platform: "darwin" | "win32" | "linux";
      readonly showMacNotification?: ReturnType<typeof vi.fn>;
      readonly closeMacNotification?: ReturnType<typeof vi.fn>;
      readonly exposeMacBridge?: boolean;
    }) => {
      const previousDesktopBridge = window.desktopBridge;
      const previousHaloBridge = (window as { haloDesktopBridge?: unknown }).haloDesktopBridge;
      const macEventListeners = new Set<(event: unknown) => void>();
      const revealWindow = vi.fn().mockResolvedValue(undefined);
      const showMacNotification = options.showMacNotification ?? vi.fn().mockResolvedValue(true);
      const closeMacNotification =
        options.closeMacNotification ?? vi.fn().mockResolvedValue(undefined);
      const onMacNotificationEvent = vi.fn((listener: (event: unknown) => void) => {
        macEventListeners.add(listener);
        return () => {
          macEventListeners.delete(listener);
        };
      });
      window.desktopBridge = {
        getClientPlatform: () => options.platform,
        revealWindow,
        onNotificationBadgeClear: () => () => {},
        setNotificationBadge: vi.fn().mockResolvedValue(undefined),
      } as never;
      if (options.exposeMacBridge !== false) {
        (window as { haloDesktopBridge?: unknown }).haloDesktopBridge = {
          showMacNotification,
          closeMacNotification,
          onMacNotificationEvent,
        };
      }
      stack.defer(() => {
        if (previousDesktopBridge === undefined) delete window.desktopBridge;
        else window.desktopBridge = previousDesktopBridge;
        if (previousHaloBridge === undefined) {
          delete (window as { haloDesktopBridge?: unknown }).haloDesktopBridge;
        } else {
          (window as { haloDesktopBridge?: unknown }).haloDesktopBridge = previousHaloBridge;
        }
      });
      return {
        revealWindow,
        showMacNotification,
        closeMacNotification,
        onMacNotificationEvent,
        emitMacEvent: (event: unknown) => {
          for (const listener of macEventListeners) listener(event);
        },
      };
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it.each(["hasPendingApprovals"] as const)(
  "badges %s and clears when notifications are disabled",
  async (flag) => {
    await using app = setup();
    app.start();
    state.shells.set("one", shell({ [flag]: true }));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
    });
    state.mode = "sound";
    app.changeSettings();
    expect(state.badge).toHaveBeenLastCalledWith(0);
    expect(notification.close).toHaveBeenCalled();
  },
);

it("mutes scheduled runs by default and honors the host's opt-in for later runs", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  app.start();
  const scheduled = (turnId: string, completedAt: string, latestRunAutomation: boolean) =>
    shell({
      automationThread: true,
      latestRunAutomation,
      latestTurn: { turnId, state: "completed", completedAt },
    });

  state.shells.set("one", scheduled("scheduled-1", "2026-09-13T07:01:00.000Z", true));
  state.shells.set("one", scheduled("manual", "2026-09-13T07:02:00.000Z", false));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.sound).toHaveBeenCalledTimes(1);

  registry.set(notificationConfigAtom("one"), { settings: { haloAutomationNotifications: true } });
  state.shells.set("one", scheduled("scheduled-2", "2026-09-13T07:03:00.000Z", true));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(state.sound).toHaveBeenCalledTimes(2);
});

it.each(["hasPendingApprovals"] as const)(
  "notifies once per %s request, not again as queued runs start behind it",
  async (flag) => {
    await using app = setup();
    app.start();
    const waiting = (turnId: string, pendingRequestId: string) =>
      shell({
        [flag]: true,
        pendingRequestId,
        latestTurn: { turnId, state: "running", completedAt: null },
      });
    state.shells.set("one", waiting("turn-1", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-2"));
    const title = flag === "hasPendingApprovals" ? "Approval needed" : "Input needed";
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
    expect(TestNotification.sent.map(({ options }) => options.body)).toEqual([title, title]);
  },
);

it("uses native Windows completion notifications without a persistent browser banner", async () => {
  await using app = setup();
  const show = vi.fn<(notification: DesktopThreadNotification) => Promise<boolean>>(
    async () => true,
  );
  const revealWindow = vi.fn(async () => undefined);
  const close = vi.fn(async () => undefined);
  let emit: ((event: DesktopThreadNotificationEvent) => void) | undefined;
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "win32",
    getLocalEnvironmentEnabled: () => true,
    threadNotifications: {
      show,
      close,
      setReady: async () => undefined,
      onEvent: (listener: (event: DesktopThreadNotificationEvent) => void) => {
        emit = listener;
        return () => undefined;
      },
    },
    revealWindow,
    onNotificationBadgeClear: () => () => undefined,
  });
  state.shells.set("one", sideChat(thread.latestTurn));
  app.start();
  using _timers = fakeTimers();
  const completed = sideChat({
    turnId: "turn",
    state: "completed",
    completedAt: "2026-09-13T07:00:01.000Z",
  });
  state.shells.set("one", completed);
  await vi.runOnlyPendingTimersAsync();
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: "one",
      threadId: "side-chat",
      sideChatParentId: "parent",
      title: "Side question",
      body: "Thread completed",
    }),
  );
  expect(TestNotification.sent).toEqual([]);
  const shown = show.mock.calls[0]![0];
  const parent = { environmentId: shown.environmentId, threadId: ThreadId.make("parent") };
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => useRightPanelStore.getState().removeThread(parent));

  // A saved remote can load before the primary environment and its threads.
  app.setEnvironmentIds(["two"]);
  close.mockClear();
  const clicked = { ...shown, id: "c815595b-7739-4ff0-aef9-ec101a341639" };
  emit!({ type: "restore", notifications: [clicked] });
  emit!({ type: "activated", target: clicked });
  expect(revealWindow).toHaveBeenCalledTimes(1);
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: parent,
  });
  expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, parent)?.id).toBe(
    "thread:side-chat",
  );
  expect(state.badge).toHaveBeenLastCalledWith(0);

  const retained = { ...shown, id: "36dd0c75-70bf-4123-a79f-53444c5b3ab7" };
  emit!({ type: "restore", notifications: [retained] });
  state.shells.set("one", { status: "empty", snapshot: Option.none() });
  app.setEnvironmentIds(["two", "one"]);
  state.shells.set("one", completed);
  expect(close).not.toHaveBeenCalled();
  app.setEnvironmentIds(["two"]);
  expect(close).toHaveBeenCalledWith(retained.id);
  emit!({ type: "failed", notification: retained });
  expect(TestNotification.sent).toEqual([]);
});

it("falls back to a tracked browser notification when native delivery fails", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  let emit: ((event: DesktopThreadNotificationEvent) => void) | undefined;
  const show = vi.fn<(notification: DesktopThreadNotification) => Promise<boolean>>(
    async () => true,
  );
  const close = vi.fn(async () => undefined);
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "win32",
    threadNotifications: {
      show,
      close,
      setReady: async () => undefined,
      onEvent: (listener: (event: DesktopThreadNotificationEvent) => void) => {
        emit = listener;
        return () => undefined;
      },
    },
    onNotificationBadgeClear: () => () => undefined,
    revealWindow: async () => undefined,
  });
  app.start();
  state.badge.mockClear();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  const shown = show.mock.calls[0]![0];
  expect(TestNotification.sent).toHaveLength(0);
  emit!({ type: "failed", notification: shown });
  emit!({ type: "failed", notification: shown });
  expect(TestNotification.sent).toHaveLength(1);
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread");
  expect(notification.options).toMatchObject({
    body: "Approval needed",
    tag: expect.stringContaining(shown.tag),
  });
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(state.badge.mock.calls).not.toContainEqual([0]);
  expect(state.sound).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledWith(shown.id);
  expect(notification.close).not.toHaveBeenCalled();
  state.mode = "off";
  app.changeSettings();
  expect(notification.close).toHaveBeenCalledOnce();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("presents a single completion when a connected monitor finishes its run with a final wake", async () => {
  await using app = setup();
  using _timers = fakeTimers();
  state.mode = "notifications-and-sound";
  app.start();
  const watching = (
    turnId: string,
    turnState: string,
    completedAt: string | null,
    latestRunBackgroundWake: boolean,
    pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "monitor" }>,
  ) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId, state: turnState, completedAt },
          }),
          latestRunBackgroundWake,
          pendingBackgroundTasks,
        },
      ],
    }),
  });
  const monitor = [{ taskId: "watch", kind: "monitor" as const }];
  const titles = () => TestNotification.sent.map(({ options }) => options.body);
  state.shells.set(
    "one",
    watching("turn", "completed", "2026-09-13T07:00:01.000Z", false, monitor),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(titles()).toEqual(["Thread completed"]);

  state.shells.set("one", watching("wake", "running", null, true, monitor));
  state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, monitor));
  expect(titles()).toEqual(["Thread completed"]);

  // The adapter drains the roster before the final wake starts.
  state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []));
  expect(titles()).toEqual(["Thread completed"]);

  state.shells.set("one", watching("final", "running", null, false, []));
  vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
  state.shells.set("one", watching("final", "completed", "2026-09-13T07:00:11.000Z", false, []));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(titles()).toEqual(["Thread completed", "Thread completed"]);
  expect(state.sound).toHaveBeenCalledTimes(2);
});

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies for offline completion and %s once across reconnects",
  async (flag) => {
    await using app = setup();
    const asking = { id: "asking", hasPendingApprovals: true };
    const offline = { id: "offline", [flag]: true };
    const done = {
      id: "done",
      latestTurn: {
        turnId: "done-turn",
        state: "completed",
        completedAt: "2026-09-13T07:00:00.000Z",
      },
    };
    state.shells.set("one", shell({ id: "working" }, { id: "asking" }, { id: "offline" }, done));
    app.start();
    state.shells.set("one", shell({ id: "working" }, asking, { id: "offline" }, done));
    state.shells.set("one", {
      ...shell({ id: "working" }, asking, { id: "offline" }, done),
      status: "cached",
    });

    const completed = {
      id: "working",
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    };
    state.shells.set("one", {
      ...shell(completed, asking, offline, done),
      status: "synchronizing",
    });
    state.shells.set("one", shell(completed, asking, offline, done));

    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(3));
    expect(TestNotification.sent.map(({ options }) => options.body)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
    state.shells.set("one", { ...shell(completed, asking, offline, done), status: "cached" });
    state.shells.set("one", shell(completed, asking, offline, done));
    expect(TestNotification.sent.map(({ options }) => options.body)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
  },
);

it("closes a completion notification once the thread is read on another client", async () => {
  await using app = setup();
  app.start();
  const completedAt = "2026-09-13T07:05:00.000Z";
  const completed = (lastVisitedAt: string | null) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId: "turn", state: "completed", completedAt },
          }),
          lastVisitedAt: lastVisitedAt === null ? null : DateTime.makeUnsafe(lastVisitedAt),
        },
      ],
    }),
  });
  state.shells.set("one", completed(null));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread");
  expect(notification.options.body).toBe("Thread completed");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  state.shells.set("one", completed("2026-09-13T07:06:00.000Z"));
  expect(notification.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("quotes the finished thread's reply under its title", async () => {
  await using app = setup();
  app.start();
  state.reply = "**Shipped** the fix and the `vp test` run passed.";
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread");
  expect(notification.options.body).toBe("Shipped the fix and the vp test run passed.");
});

it("stays quiet for finished turns but still alerts approvals when only notifying on need", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.onlyWhenNeeded = true;
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent[0]?.title).toBe("Test thread");
  expect(TestNotification.sent[0]?.options.body).toBe("Approval needed");
  expect(state.sound).toHaveBeenCalledTimes(1);
  expect(state.sound).toHaveBeenCalledWith("input", expect.any(Function));
});

it("asks for input when a run ended on blocked tool calls, also through the browser fallback", async () => {
  await using app = setup();
  state.onlyWhenNeeded = true;
  state.reply = "I could not run the command.";
  app.installDesktopBridges({
    platform: "darwin",
    showMacNotification: vi.fn().mockResolvedValue(false),
  });
  app.start();
  const blocked = toV2ThreadShell({
    ...thread,
    latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
  });
  state.shells.set("one", {
    status: "live",
    snapshot: Option.some({ threads: [{ ...blocked, latestRunPermissionDenied: true }] }),
  });
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent[0]!.title).toBe("Test thread");
  expect(TestNotification.sent[0]!.options.body).toBe("Input needed");
});

it("gives a macOS replacement banner its own tag, so closing the previous one keeps it", async () => {
  await using app = setup();
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    onNotificationBadgeClear: () => () => {},
    revealWindow: async () => {},
  });
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const first = TestNotification.sent[0]!;
  window.dispatchEvent(new Event("focus"));
  expect(first.close).not.toHaveBeenCalled();

  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "request-2" }));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  const replacement = TestNotification.sent[1]!;
  expect(first.close).toHaveBeenCalled();
  expect(replacement.tag).not.toBe(first.tag);
  expect(replacement.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
});

it("gives each Windows notification for a thread its own tag and closes the previous one", async () => {
  await using app = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  app.start();
  const waiting = (pendingRequestId: string) =>
    shell({ hasPendingApprovals: true, pendingRequestId });
  state.shells.set("one", waiting("request-1"));
  state.shells.set("one", waiting("request-2"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  const [first, second] = TestNotification.sent;
  expect(second!.tag).not.toBe(first!.tag);
  expect(first!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  second!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
  });
});

it("follows this tab's project filter without replaying suppressed alerts", async () => {
  await using app = setup();
  app.start();
  const completed = (turnId: string, completedAt: string) =>
    shell({ latestTurn: { turnId, state: "completed", completedAt } });
  const titles = () => TestNotification.sent.map(({ options }) => options.body);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  state.shells.set("one", completed("turn", "2026-09-13T07:00:01.000Z"));
  expect(titles()).toEqual([]);
  expect(state.sound).not.toHaveBeenCalled();

  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  expect(titles()).toEqual([]);

  state.shells.set(
    "one",
    shell({ latestTurn: { turnId: "next", state: "running", completedAt: null } }),
  );
  state.shells.set("one", completed("next", "2026-09-13T07:00:05.000Z"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(titles()).toEqual(["Thread completed"]);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("stays quiet for environments hidden in the sidebar", async () => {
  await using app = setup();
  useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [EnvironmentId.make("two")] });
  app.start();

  state.shells.set("two", shell({ title: "Hidden", hasPendingApprovals: true }));
  state.shells.set("one", shell({ title: "Visible", hasPendingApprovals: true }));

  await vi.waitFor(() => expect(TestNotification.sent.length).toBeGreaterThan(0));
  expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Visible"]);

  useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [EnvironmentId.make("one")] });
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("notifies like the sidebar when the filtered project has not loaded", async () => {
  await using app = setup();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["offline:/repo/elsewhere"] });
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent.map(({ options }) => options.body)).toEqual(["Thread completed"]);
});

it("keeps unvisited thread badges and active pending approvals intact across window focus", async () => {
  await using app = setup();
  state.shells.set("one", shell({ id: "done-thread" }, { id: "approval-thread" }));
  app.start();
  state.shells.set(
    "one",
    shell(
      {
        id: "done-thread",
        latestTurn: { turnId: "t1", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
      },
      { id: "approval-thread", hasPendingApprovals: true, pendingRequestId: "req-1" },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(state.badge).toHaveBeenLastCalledWith(2);

  // Focusing the window on a different thread must NOT wipe unread notifications or badge.
  focused = true;
  app.openThread("one", "other-thread");
  window.dispatchEvent(new Event("focus"));
  expect(state.badge).toHaveBeenLastCalledWith(2);
  expect(TestNotification.sent[0]!.close).not.toHaveBeenCalled();
  expect(TestNotification.sent[1]!.close).not.toHaveBeenCalled();

  // Opening the completed thread while focused clears ONLY that thread's notification.
  app.openThread("one", "done-thread");
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(TestNotification.sent[1]!.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Opening the approval thread keeps its badge until the approval itself is resolved.
  app.openThread("one", "approval-thread");
  expect(TestNotification.sent[1]!.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Resolving the approval clears its notification and badge.
  state.shells.set(
    "one",
    shell(
      {
        id: "done-thread",
        latestTurn: { turnId: "t1", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
      },
      { id: "approval-thread", hasPendingApprovals: false },
    ),
  );
  expect(TestNotification.sent[1]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("retains pending approval badge until acknowledged and prevents double responses on macOS", async () => {
  await using app = setup();
  const bridge = app.installDesktopBridges({ platform: "darwin" });
  let resolveRpc!: () => void;
  state.respondToApprovalRun = () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          resolveRpc = resolve;
        }),
    );

  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-42" }));
  await vi.waitFor(() => expect(bridge.showMacNotification).toHaveBeenCalledTimes(1));
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.badge).toHaveBeenLastCalledWith(1);
  const call = bridge.showMacNotification.mock.calls[0]![0];
  expect(call).toMatchObject({
    title: "Test thread",
    body: "Approval needed",
    environmentId: "one",
    threadId: "thread",
    approvalRequestId: "req-42",
    approveLabel: "Approve",
    denyLabel: "Deny",
  });

  // Clicking Approve starts the RPC, retains the badge while in flight, and blocks duplicates.
  const approvalEvent = {
    type: "approval",
    tag: call.tag,
    environmentId: "one",
    threadId: "thread",
    requestId: "req-42",
    decision: "accept",
  };
  bridge.emitMacEvent({ ...approvalEvent, requestId: "replaced-request" });
  bridge.emitMacEvent({ ...approvalEvent, environmentId: "other-server" });
  expect(state.respondToApproval).not.toHaveBeenCalled();
  bridge.emitMacEvent(approvalEvent);
  bridge.emitMacEvent(approvalEvent);
  await vi.waitFor(() => expect(state.respondToApproval).toHaveBeenCalledTimes(1));
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(bridge.closeMacNotification).not.toHaveBeenCalled();

  // Only after acknowledgement does the badge clear; further duplicate events stay ignored.
  resolveRpc();
  await vi.waitFor(() => expect(state.badge).toHaveBeenLastCalledWith(0));
  expect(bridge.closeMacNotification).toHaveBeenCalledWith(call.tag);
  bridge.emitMacEvent(approvalEvent);
  expect(state.respondToApproval).toHaveBeenCalledTimes(1);
});

it("keeps a newer replacement approval badged when an older approval RPC resolves", async () => {
  await using app = setup();
  const bridge = app.installDesktopBridges({ platform: "darwin" });
  let resolveFirstRpc!: () => void;
  state.respondToApprovalRun = () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstRpc = resolve;
        }),
    );

  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-1" }));
  await vi.waitFor(() => expect(bridge.showMacNotification).toHaveBeenCalledTimes(1));
  const tag = bridge.showMacNotification.mock.calls[0]![0].tag;

  bridge.emitMacEvent({
    type: "approval",
    tag,
    environmentId: "one",
    threadId: "thread",
    requestId: "req-1",
    decision: "accept",
  });
  await vi.waitFor(() => expect(state.respondToApproval).toHaveBeenCalledTimes(1));

  // A second approval replaces the same thread tag while req-1's RPC is still in flight.
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-2" }));
  await vi.waitFor(() => expect(bridge.showMacNotification).toHaveBeenCalledTimes(2));
  bridge.closeMacNotification.mockClear();

  resolveFirstRpc();
  await Promise.resolve();
  await Promise.resolve();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(bridge.closeMacNotification).not.toHaveBeenCalled();
});

it("reports failed approval RPC, retains badge, reveals thread, and clears after reconnect recovery", async () => {
  await using app = setup();
  const bridge = app.installDesktopBridges({ platform: "darwin" });
  state.respondToApprovalRun = () =>
    Effect.fail(new TestApprovalError({ message: "Environment offline" }));

  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-offline" }));
  await vi.waitFor(() => expect(bridge.showMacNotification).toHaveBeenCalledTimes(1));
  const tag = bridge.showMacNotification.mock.calls[0]![0].tag;
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Environment disconnects; pending approval stays retained while temporarily unavailable.
  state.shells.set("one", {
    ...shell({ hasPendingApprovals: true, pendingRequestId: "req-offline" }),
    status: "cached",
  });
  expect(state.badge).toHaveBeenLastCalledWith(1);

  bridge.emitMacEvent({
    type: "approval",
    tag,
    environmentId: "one",
    threadId: "thread",
    requestId: "req-offline",
    decision: "accept",
  });

  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Failed to submit approval decision.",
        description: "Environment offline",
      }),
    ),
  );
  expect(window.focus).toHaveBeenCalled();
  expect(bridge.revealWindow).toHaveBeenCalled();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
  });
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(bridge.closeMacNotification).not.toHaveBeenCalled();

  // Opening/focusing the revealed thread and reconnecting with an updated visit still keeps the badge
  // until the pending approval itself is resolved.
  focused = true;
  app.openThread("one", "thread");
  state.shells.set(
    "one",
    shell({
      hasPendingApprovals: true,
      pendingRequestId: "req-offline",
      lastVisitedAt: "2026-09-13T07:06:00.000Z",
    }),
  );
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Once the approval resolves after reconnect, the badge clears.
  state.shells.set("one", shell({ hasPendingApprovals: false }));
  expect(bridge.closeMacNotification).toHaveBeenCalledWith(tag);
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("clears archived and deleted entries without dropping temporarily unavailable environments", async () => {
  await using app = setup();
  state.shells.set(
    "one",
    shell({ id: "archived-thread" }, { id: "deleted-thread" }, { id: "removed-approval" }),
  );
  state.shells.set("two", shell({ id: "offline-thread" }));
  app.start();

  state.shells.set(
    "one",
    shell(
      {
        id: "archived-thread",
        latestTurn: { turnId: "t1", state: "completed", completedAt: "2026-09-13T07:01:00.000Z" },
      },
      {
        id: "deleted-thread",
        latestTurn: { turnId: "t2", state: "completed", completedAt: "2026-09-13T07:02:00.000Z" },
      },
      { id: "removed-approval", hasPendingApprovals: true, pendingRequestId: "req-gone" },
    ),
  );
  state.shells.set(
    "two",
    shell({
      id: "offline-thread",
      latestTurn: { turnId: "t3", state: "completed", completedAt: "2026-09-13T07:03:00.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(4));
  const [archivedNotif, deletedNotif, removedApprovalNotif, offlineNotif] = TestNotification.sent;
  expect(state.badge).toHaveBeenLastCalledWith(4);

  // Environment "two" goes temporarily unavailable (cached -> empty) even while tag hiding is on.
  state.shells.set("two", { status: "cached", snapshot: Option.none() });
  state.shells.set("two", { status: "empty", snapshot: Option.none() });
  app.setHidingState(true, [
    { environmentId: "one", threadId: "archived-thread" },
    { environmentId: "one", threadId: "deleted-thread" },
    { environmentId: "one", threadId: "removed-approval" },
  ]);
  expect(offlineNotif!.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(4);

  // Archiving, deleting, and removing from a live snapshot clear only those entries.
  state.shells.set(
    "one",
    shell(
      {
        id: "archived-thread",
        archivedAt: "2026-09-13T07:05:00.000Z",
        latestTurn: { turnId: "t1", state: "completed", completedAt: "2026-09-13T07:01:00.000Z" },
      },
      {
        id: "deleted-thread",
        deletedAt: "2026-09-13T07:05:00.000Z",
        latestTurn: { turnId: "t2", state: "completed", completedAt: "2026-09-13T07:02:00.000Z" },
      },
    ),
  );
  expect(archivedNotif!.close).toHaveBeenCalled();
  expect(deletedNotif!.close).toHaveBeenCalled();
  expect(removedApprovalNotif!.close).toHaveBeenCalled();
  expect(offlineNotif!.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
});

it("guards delayed reply extraction against identity, mode, eligibility, focus/visited, and lifecycle changes", async () => {
  await using app = setup();
  const pendingReplies: Array<(reply: string | null) => void> = [];
  state.replyHandler = (present) => {
    pendingReplies.push(present);
  };
  app.start();

  const triggerCompletion = (turnId: string, completedAt: string) => {
    state.shells.set("one", shell({ latestTurn: { turnId, state: "running", completedAt: null } }));
    state.shells.set("one", shell({ latestTurn: { turnId, state: "completed", completedAt } }));
  };

  // 1. Identity changed (new run started) before reply resolves.
  triggerCompletion("t1", "2026-09-13T07:01:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  state.shells.set(
    "one",
    shell({ latestTurn: { turnId: "t2", state: "running", completedAt: null } }),
  );
  pendingReplies.shift()!("Stale reply");
  expect(TestNotification.sent).toHaveLength(0);

  // 2. Thread visited before reply resolves.
  triggerCompletion("t3", "2026-09-13T07:02:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  state.shells.set(
    "one",
    shell({
      lastVisitedAt: "2026-09-13T07:02:30.000Z",
      latestTurn: { turnId: "t3", state: "completed", completedAt: "2026-09-13T07:02:00.000Z" },
    }),
  );
  pendingReplies.shift()!("Visited reply");
  expect(TestNotification.sent).toHaveLength(0);

  // 3. Window focused on this thread before reply resolves.
  triggerCompletion("t4", "2026-09-13T07:03:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  focused = true;
  app.openThread("one", "thread");
  pendingReplies.shift()!("Focused reply");
  expect(TestNotification.sent).toHaveLength(0);
  focused = false;
  app.openThread("one", "other");

  // 4. Thread becomes ineligible (archived / hidden) before reply resolves.
  triggerCompletion("t5", "2026-09-13T07:04:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  state.shells.set(
    "one",
    shell({
      archivedAt: "2026-09-13T07:04:30.000Z",
      latestTurn: { turnId: "t5", state: "completed", completedAt: "2026-09-13T07:04:00.000Z" },
    }),
  );
  pendingReplies.shift()!("Archived reply");
  expect(TestNotification.sent).toHaveLength(0);
  state.shells.set("one", shell());

  // 5. Mode changed before reply resolves.
  triggerCompletion("t6", "2026-09-13T07:05:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  state.mode = "sound";
  app.changeSettings();
  pendingReplies.shift()!("Old mode reply");
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.sound).not.toHaveBeenCalled();

  // 6. Coordinator disposed before reply resolves.
  state.mode = "notifications";
  app.changeSettings();
  triggerCompletion("t7", "2026-09-13T07:06:00.000Z");
  await vi.waitFor(() => expect(pendingReplies).toHaveLength(1));
  app.stop();
  pendingReplies.shift()!("Disposed reply");
  expect(TestNotification.sent).toHaveLength(0);
});

it("guards native Mac notification fallback against replacement races, focus, mode, eligibility, and disposal", async () => {
  await using app = setup();
  const pendingShows: Array<{
    readonly resolve: (shown: boolean) => void;
    readonly reject: (error: unknown) => void;
  }> = [];
  const showMacNotification = vi.fn(
    () =>
      new Promise<boolean>((resolve, reject) => {
        pendingShows.push({ resolve, reject });
      }),
  );
  const bridge = app.installDesktopBridges({ platform: "darwin", showMacNotification });
  app.start();

  // Replacement race: req-1 is superseded by req-2 before req-1 fails to show.
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-1" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(1));
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-2" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(2));
  pendingShows[1]!.resolve(true);
  pendingShows[0]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Clear req-2 and test a valid fallback on rejection -> shows browser Notification.
  state.shells.set("one", shell({ hasPendingApprovals: false }));
  expect(state.badge).toHaveBeenLastCalledWith(0);
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-3" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(3));
  pendingShows[2]!.reject(new Error("IPC failed"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Focus change while showMacNotification is in flight blocks browser fallback.
  state.shells.set("one", shell({ hasPendingApprovals: false }));
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-4" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(4));
  focused = true;
  pendingShows[3]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.badge).toHaveBeenLastCalledWith(0);
  focused = false;

  // Visited completion while showMacNotification is in flight blocks browser fallback.
  state.shells.set(
    "one",
    shell({ latestTurn: { turnId: "tc", state: "running", completedAt: null } }),
  );
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "tc", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  await vi.waitFor(() => expect(pendingShows).toHaveLength(5));
  state.shells.set(
    "one",
    shell({
      lastVisitedAt: "2026-09-13T07:05:30.000Z",
      latestTurn: { turnId: "tc", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  pendingShows[4]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.badge).toHaveBeenLastCalledWith(0);

  // Mode disabled while showMacNotification is in flight blocks browser fallback.
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-mode" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(6));
  state.mode = "sound";
  app.changeSettings();
  pendingShows[5]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.badge).toHaveBeenLastCalledWith(0);

  // Archived/ineligible thread while showMacNotification is in flight blocks browser fallback.
  state.mode = "notifications";
  app.changeSettings();
  state.shells.set("one", shell({ hasPendingApprovals: false }));
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-arch" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(7));
  state.shells.set(
    "one",
    shell({
      hasPendingApprovals: true,
      pendingRequestId: "req-arch",
      archivedAt: "2026-09-13T07:06:00.000Z",
    }),
  );
  pendingShows[6]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.badge).toHaveBeenLastCalledWith(0);

  // Disposal while showMacNotification is in flight blocks fallback and closes late true result.
  state.shells.set("one", shell({ hasPendingApprovals: false }));
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-5" }));
  await vi.waitFor(() => expect(pendingShows).toHaveLength(8));
  bridge.closeMacNotification.mockClear();
  app.stop();
  pendingShows[7]!.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(bridge.closeMacNotification).toHaveBeenCalled();
  expect(TestNotification.sent).toHaveLength(1);
});

it.each(["win32", "linux"] as const)(
  "limits Mac notification bridge usage to Darwin platforms (%s)",
  async (platform) => {
    await using app = setup();
    const bridge = app.installDesktopBridges({ platform });
    using _platform = vi
      .spyOn(navigator, "platform", "get")
      .mockReturnValue(platform === "win32" ? "Win32" : "Linux x86_64");
    app.start();

    state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "req-nonmac" }));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(bridge.showMacNotification).not.toHaveBeenCalled();
    expect(bridge.onMacNotificationEvent).not.toHaveBeenCalled();
    expect(state.badge).toHaveBeenLastCalledWith(1);
  },
);

const sideChat = (latestTurn: (typeof thread)["latestTurn"], hasPendingApprovals = false) => ({
  status: "live",
  snapshot: Option.some({
    threads: [
      toV2ThreadShell({ ...thread, id: "parent" }),
      {
        ...toV2ThreadShell({
          ...thread,
          id: "side-chat",
          title: "Side question",
          latestTurn,
          hasPendingApprovals,
        }),
        lineage: {
          rootThreadId: "parent",
          parentThreadId: "parent",
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
    ],
  }),
});

it("notifies when a side chat finishes", async () => {
  await using app = setup();
  state.shells.set("one", sideChat(thread.latestTurn));
  app.start();
  // Its requests notify through the parent, so only the result is its own.
  state.shells.set("one", sideChat(thread.latestTurn, true));
  state.shells.set(
    "one",
    sideChat({ turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent[0]?.title).toBe("Side question");
  TestNotification.sent[0]!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "parent" },
  });
});

it.each([
  ["completed", "Thread completed"],
  ["error", "Thread failed"],
])("notifies once when a finished side chat's follow-up is %s offline", async (result, title) => {
  await using app = setup();
  const firstTurn = { turnId: "first", state: result, completedAt: "2026-09-13T07:00:01.000Z" };
  const first = sideChat(firstTurn);
  const followUp = sideChat({
    turnId: "follow-up",
    state: result,
    completedAt: "2026-09-13T07:05:00.000Z",
  });
  state.shells.set("one", sideChat(firstTurn, true));
  app.start();
  // Closing a request that hid the first result must not announce it.
  state.shells.set("one", first);
  state.shells.set("one", { ...first, status: "cached" });
  state.shells.set("one", followUp);
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  state.shells.set("one", { ...followUp, status: "cached" });
  state.shells.set("one", followUp);
  expect(TestNotification.sent.map(({ options }) => options.body)).toEqual([title]);
});

it.each(["macOS notification", "toast"])(
  "closes a side chat's %s when its parent opens with it in the panel",
  async (surface) => {
    await using app = setup();
    using _bridge = stubGlobal("desktopBridge", {
      getClientPlatform: () => "darwin",
      onNotificationBadgeClear: () => () => {},
      revealWindow: async () => {},
    });
    const parentRef = {
      environmentId: EnvironmentId.make("one"),
      threadId: ThreadId.make("parent"),
    };
    useRightPanelStore.getState().openThread(parentRef, ThreadId.make("side-chat"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => useRightPanelStore.getState().removeThread(parentRef));
    state.inApp = true;
    focused = surface === "toast";
    state.toast.mockReturnValue("side-chat-toast");
    state.shells.set("one", sideChat(thread.latestTurn));
    app.start();
    app.openThread("one", "elsewhere");
    state.shells.set(
      "one",
      sideChat({ turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" }),
    );
    const sent = () => (surface === "toast" ? state.toast.mock.calls : TestNotification.sent);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));

    focused = true;
    window.dispatchEvent(new Event("focus"));
    app.openThread("one", "parent");
    if (surface === "toast") expect(state.closeToast).toHaveBeenCalledWith("side-chat-toast");
    else expect(TestNotification.sent[0]!.close).toHaveBeenCalledOnce();
  },
);
