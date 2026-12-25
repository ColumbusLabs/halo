import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import type { VisitThreadInput } from "../operations/commands.ts";
import { makeThreadOpenLedger } from "./threadSearch.ts";
import {
  createAppActiveViewingAtom,
  createVisitReadyAtom,
  mergeVisitShellWithDetail,
} from "./threadVisitInput.halo.ts";
import { createThreadVisitTracker, type VisitedShell } from "./threadVisits.ts";

const environmentId = EnvironmentId.make("env-halo-visits");

function at(seconds: number) {
  return `2026-01-01T00:00:${String(seconds).padStart(2, "0")}.000Z`;
}

function connectionState(phase: SupervisorConnectionState["phase"]): SupervisorConnectionState {
  return { ...AVAILABLE_CONNECTION_STATE, phase };
}

it("waits for an active foreground and confirmed connection on notification open, then marks read immediately", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  try {
    const threadId = ThreadId.make("thread-notification-resume");
    const ref = { environmentId, threadId };
    let appState = "inactive";
    const appStateListeners = new Set<() => void>();
    const setAppState = (next: string) => {
      appState = next;
      for (const listener of appStateListeners) listener();
    };

    const connectionAtom = Atom.make(AsyncResult.success(connectionState("connected")));
    const unconfirmedAtom = Atom.make(false);
    const sessionGenerationAtom = Atom.make(1);
    const shellAtom = Atom.make<VisitedShell | null>({
      environmentId,
      id: threadId,
      updatedAt: at(10),
      lastVisitedAt: at(10),
      latestRun: { completedAt: at(10) },
    });

    const attempts: Array<VisitThreadInput> = [];
    const visits: Array<VisitThreadInput> = [];
    const tracker = createThreadVisitTracker({
      threadOpens: makeThreadOpenLedger(),
      threadShellAtom: () => shellAtom,
      sessionGenerationAtom: () => sessionGenerationAtom,
      viewingAtom: createAppActiveViewingAtom({
        current: () => appState,
        subscribe: (listener) => {
          appStateListeners.add(listener);
          return () => appStateListeners.delete(listener);
        },
      }),
      readyAtom: createVisitReadyAtom({
        connectionStateAtom: () => connectionAtom,
        unconfirmedAtom: () => unconfirmedAtom,
      }),
      visit: {
        label: "test-visit",
        run: (_registry, value) =>
          Effect.sync(() => {
            attempts.push(value.input);
            visits.push(value.input);
          }),
      },
    });

    const registry = AtomRegistry.make();
    const unmount = registry.mount(tracker(ref));
    await vi.advanceTimersByTimeAsync(0);
    // Notification tap opened the screen before AppState became active: do not fire on stale socket.
    expect(attempts).toEqual([]);

    // App enters active foreground; resume probe marks the pre-suspend socket unconfirmed first.
    registry.set(unconfirmedAtom, true);
    setAppState("active");
    await vi.advanceTimersByTimeAsync(200);
    expect(attempts).toEqual([]);

    // 300ms later the replacement socket connects and delivers the completed run from the notification.
    registry.set(sessionGenerationAtom, 2);
    registry.set(shellAtom, {
      environmentId,
      id: threadId,
      updatedAt: at(25),
      lastVisitedAt: at(10),
      latestRun: { completedAt: at(25) },
    });
    registry.set(unconfirmedAtom, false);
    await vi.advanceTimersByTimeAsync(0);

    // User backs out 1 second later: visit already went out without a 10s retry cooldown.
    await vi.advanceTimersByTimeAsync(1_000);
    unmount();
    expect(visits).toEqual([{ threadId, visitedAt: at(25), opened: true }]);
  } finally {
    vi.useRealTimers();
  }
});

it("retries an unseen completion immediately on a new session instead of waiting 10s", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  try {
    const threadId = ThreadId.make("thread-stale-socket-drop");
    const ref = { environmentId, threadId };
    const sessionGenerationAtom = Atom.make(1);
    const shellAtom = Atom.make<VisitedShell | null>({
      environmentId,
      id: threadId,
      updatedAt: at(10),
      lastVisitedAt: at(10),
      latestRun: { completedAt: at(10) },
    });

    let online = false;
    const visits: Array<VisitThreadInput> = [];
    const attempts: Array<VisitThreadInput> = [];
    const tracker = createThreadVisitTracker({
      threadOpens: makeThreadOpenLedger(),
      threadShellAtom: () => shellAtom,
      sessionGenerationAtom: () => sessionGenerationAtom,
      visit: {
        label: "test-visit",
        run: (_registry, value) =>
          Effect.suspend(() => {
            attempts.push(value.input);
            if (!online) return Effect.fail("disconnected");
            visits.push(value.input);
            return Effect.void;
          }),
      },
    });

    const registry = AtomRegistry.make();
    const unmount = registry.mount(tracker(ref));
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(1);
    expect(visits).toEqual([]);

    // Replacement socket comes up 400ms later with the unseen completion.
    await vi.advanceTimersByTimeAsync(400);
    online = true;
    registry.set(shellAtom, {
      environmentId,
      id: threadId,
      updatedAt: at(30),
      lastVisitedAt: at(10),
      latestRun: { completedAt: at(30) },
    });
    registry.set(sessionGenerationAtom, 2);
    await vi.advanceTimersByTimeAsync(0);

    // Backing out right away still leaves the completion marked read.
    unmount();
    expect(visits).toEqual([{ threadId, visitedAt: at(30), opened: true }]);
  } finally {
    vi.useRealTimers();
  }
});

it("merges newer detail timestamps ahead of a lagging shell while keeping shell lastVisitedAt sticky", () => {
  const threadId = ThreadId.make("thread-detail-ahead");
  const ref = { environmentId, threadId };
  const cachedShell: VisitedShell = {
    environmentId,
    id: threadId,
    updatedAt: at(10),
    lastVisitedAt: at(10),
    latestRun: { completedAt: at(10) },
  };

  // Detail stream delivered the new completion (t=25) before the shell snapshot caught up (t=10).
  const merged = mergeVisitShellWithDetail({
    ref,
    shell: cachedShell,
    detailUpdatedAt: DateTime.makeUnsafe(at(25)),
    detailLastVisitedAt: DateTime.makeUnsafe(at(25)),
    detailLatestRunCompletedAt: at(25),
  });
  expect(merged).toEqual({
    ...cachedShell,
    updatedAt: at(25),
    latestRun: { completedAt: at(25) },
  });

  // When the shell is already up to date, return the same reference without churn.
  const unchanged = mergeVisitShellWithDetail({
    ref,
    shell: cachedShell,
    detailUpdatedAt: DateTime.makeUnsafe(at(8)),
    detailLastVisitedAt: DateTime.makeUnsafe(at(8)),
    detailLatestRunCompletedAt: at(8),
  });
  expect(unchanged).toBe(cachedShell);

  // When a newly created thread opens from a notification before the shell list includes it.
  const detailOnly = mergeVisitShellWithDetail({
    ref,
    shell: null,
    detailUpdatedAt: DateTime.makeUnsafe(at(40)),
    detailLastVisitedAt: DateTime.makeUnsafe(at(10)),
    detailLatestRunCompletedAt: at(40),
  });
  expect(detailOnly).toEqual({
    environmentId,
    id: threadId,
    updatedAt: at(40),
    lastVisitedAt: at(10),
    latestRun: { completedAt: at(40) },
  });
});

it("advances visitedAt to completedAt when latestRun.completedAt is later than updatedAt", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  try {
    const threadId = ThreadId.make("thread-completed-ahead");
    const ref = { environmentId, threadId };
    const shellAtom = Atom.make<VisitedShell | null>({
      environmentId,
      id: threadId,
      updatedAt: at(20),
      lastVisitedAt: at(10),
      latestRun: { completedAt: at(22) },
    });
    const visits: Array<VisitThreadInput> = [];
    const tracker = createThreadVisitTracker({
      threadOpens: makeThreadOpenLedger(),
      threadShellAtom: () => shellAtom,
      sessionGenerationAtom: () => Atom.make(1),
      visit: {
        label: "test-visit",
        run: (_registry, value) =>
          Effect.sync(() => {
            visits.push(value.input);
          }),
      },
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(tracker(ref));
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    expect(visits).toEqual([{ threadId, visitedAt: at(22), opened: true }]);
  } finally {
    vi.useRealTimers();
  }
});
