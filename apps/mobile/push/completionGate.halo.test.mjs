import * as NodeAssert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { WatchState } from "./watcher-core.mjs";

const now = 1_800_000_000_000;
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
});
afterEach(() => {
  vi.useRealTimers();
});

const row = (id, extra = {}) => ({
  id,
  lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
  latestRunId: null,
  status: "running",
  pendingRuntimeRequest: null,
  ...extra,
});
const completed = (id, extra = {}) =>
  row(id, { latestRunId: `run-${id}`, status: "completed", latestRunCompletedAt: now, ...extra });
const snapshot = (threads) => ({
  kind: "snapshot",
  snapshot: { snapshotSequence: 1, threads, archivedThreads: [] },
});
const updated = (thread, sequence = 2) => ({ kind: "thread.updated", sequence, thread });
const synced = { kind: "synchronized" };

const subagent = { taskId: "agent", kind: "subagent" };
const command = { taskId: "tests", kind: "command" };
const pullRequestWatch = { taskId: "pull-request-watch:github.com/o/r#1", kind: "monitor" };
const signIn = {
  taskId: "sign-in",
  kind: "command",
  needsUserAction: true,
  needsUserActionAt: "2027-01-15T00:00:00.000Z",
};
const signInEventId = "input:background:sign-in@2027-01-15T00:00:00.000Z";

function setup(checkpoint = null) {
  const events = [];
  const cancelled = [];
  const state = new WatchState(
    "env",
    (event) => events.push(event),
    checkpoint,
    (id) => {
      cancelled.push(id);
      return true;
    },
  );
  state.setOnlyWhenDone(true);
  state.begin();
  state.item(snapshot([]));
  state.item(synced);
  return { state, events, cancelled };
}
function reconnect(state, threads) {
  state.disconnected();
  state.begin();
  state.item(snapshot(threads));
  state.item(synced);
}
const ids = (events) => events.map((event) => event.eventId);
const wait = (ms) => vi.advanceTimersByTime(ms);

test("a finished run waits for its subagent, then alerts once", () => {
  const { state, events } = setup();
  state.item(updated(completed("a", { pendingBackgroundTasks: [subagent] })));
  wait(6 * MINUTE);
  NodeAssert.deepEqual(events, []);
  state.item(updated(completed("a")));
  wait(4999);
  NodeAssert.deepEqual(events, []);
  wait(1);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);
  NodeAssert.equal(events[0].occurredAt, now + 6 * MINUTE + 5000);
  state.item(updated(completed("a", { title: "Renamed" })));
  reconnect(state, [completed("a")]);
  wait(MINUTE);
  NodeAssert.equal(events.length, 1);
});

test("a plain completion alerts after the grace, which unrelated updates do not restart", () => {
  const { state, events } = setup();
  state.item(updated(completed("a")));
  NodeAssert.deepEqual(events, []);
  wait(4000);
  state.item(updated(completed("a", { title: "Renamed" })));
  wait(1000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);
  state.item(updated(completed("a")));
  wait(MINUTE);
  NodeAssert.equal(events.length, 1);
});

test("a held or settling completion is dropped when the thread moves on", () => {
  const drops = {
    "new run": (state) => state.item(updated(row("a", { latestRunId: "next" }))),
    "stop request": (state) =>
      state.item(updated(completed("a", { latestRunStopRequested: true }))),
    removal: (state) => state.item({ kind: "thread.removed", threadId: "a", sequence: 3 }),
    "removal during catch-up": (state) => {
      state.begin();
      state.item({ kind: "thread.removed", threadId: "a", sequence: 3 });
      state.item(synced);
    },
    "missing from a new snapshot": (state) => reconnect(state, []),
  };
  for (const [name, drop] of Object.entries(drops)) {
    for (const tasks of [[subagent], []]) {
      const { state, events } = setup();
      state.item(updated(completed("a", { pendingBackgroundTasks: tasks })));
      wait(1000);
      drop(state);
      NodeAssert.equal(state.completions.has("a"), false, name);
      wait(MINUTE);
      NodeAssert.deepEqual(events, [], name);
    }
  }
});

test("a failed run drops the held completion and alerts the failure", () => {
  for (const tasks of [[subagent], []]) {
    const { state, events } = setup();
    state.item(updated(completed("a", { pendingBackgroundTasks: tasks })));
    state.item(updated(completed("a", { latestRunId: "next", status: "failed" })));
    NodeAssert.deepEqual(ids(events), ["failed:next"]);
    wait(MINUTE);
    NodeAssert.equal(events.length, 1);
  }
});

test("work that reappears during the grace holds the same run again", () => {
  const { state, events } = setup();
  state.item(updated(completed("a")));
  wait(3000);
  state.item(updated(completed("a", { activityRunStatus: "running" })));
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
  state.item(updated(completed("a")));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);
  wait(MINUTE);
  NodeAssert.equal(events.length, 1);
});

test("a progress wake waits for the work it reports on, but not for a pull request watch", () => {
  const { state, events } = setup();
  const wake = (id, tasks) =>
    completed(id, { latestRunBackgroundWake: true, pendingBackgroundTasks: tasks });
  state.item(updated(wake("a", [command])));
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
  state.item(updated(wake("a", [])));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);
  state.item(updated(wake("b", [pullRequestWatch])));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a", "completed:run-b"]);
});

test("nothing fires while disconnected, and a resync restarts the grace", () => {
  const { state, events } = setup();
  state.item(updated(completed("a")));
  wait(2000);
  state.disconnected();
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
  state.begin();
  state.item(snapshot([completed("a")]));
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
  state.item(synced);
  wait(4999);
  NodeAssert.deepEqual(events, []);
  wait(1);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);

  const resumed = setup();
  resumed.state.item(updated(completed("a")));
  reconnect(resumed.state, [row("a", { latestRunId: "next" })]);
  wait(MINUTE);
  NodeAssert.deepEqual(resumed.events, []);
});

test("a long-held run survives a reconnect and a watcher restart", () => {
  const working = completed("a", { pendingBackgroundTasks: [subagent] });
  const { state, events } = setup();
  state.item(updated(working));
  wait(10 * MINUTE);
  reconnect(state, [working]);
  state.item(updated(completed("a")));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);

  const restarted = setup({ initializedAt: now - 1000, acknowledged: [] });
  reconnect(restarted.state, [working]);
  wait(MINUTE);
  NodeAssert.deepEqual(restarted.events, []);
  restarted.state.item(updated(completed("a")));
  wait(5000);
  NodeAssert.deepEqual(ids(restarted.events), ["completed:run-a"]);
});

test("a run superseded within one catch-up does not alert", () => {
  const { state, events } = setup();
  state.begin();
  state.item(updated(completed("a"), 3));
  state.item(updated(row("a", { latestRunId: "next" }), 4));
  state.item(synced);
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
});

test("a wait outside the chat alerts once as input and is cancelled when resolved", () => {
  const { state, events, cancelled } = setup();
  const waiting = completed("a", { pendingBackgroundTasks: [signIn] });
  state.item(updated(waiting));
  state.item(updated(waiting));
  wait(MINUTE);
  NodeAssert.deepEqual(
    events.map((event) => [event.kind, event.eventId]),
    [["input", signInEventId]],
  );
  state.item(updated(completed("a")));
  NodeAssert.deepEqual(cancelled, [signInEventId]);
  wait(5000);
  NodeAssert.deepEqual(ids(events), [signInEventId, "completed:run-a"]);
});

test("a wait outside the chat is found through snapshots, auth refreshes and subagents", () => {
  const old = completed("a", {
    latestRunCompletedAt: now - 10 * MINUTE,
    pendingBackgroundTasks: [signIn],
  });
  const fromSnapshot = setup();
  reconnect(fromSnapshot.state, [old]);
  NodeAssert.deepEqual(ids(fromSnapshot.events), [signInEventId]);

  const refreshing = setup();
  refreshing.state.item(
    updated({
      ...old,
      pendingRuntimeRequest: { id: "auth", kind: "auth_refresh", createdAt: now },
    }),
  );
  NodeAssert.deepEqual(ids(refreshing.events), [signInEventId]);

  const child = setup();
  child.state.item(
    updated(
      row("child", {
        lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "subagent" },
        pendingBackgroundTasks: [signIn],
      }),
    ),
  );
  NodeAssert.deepEqual(
    child.events.map((event) => [event.kind, event.threadId, event.targetThreadId]),
    [["input", "root", "child"]],
  );
});

test("a finished run with a card still open for the user alerts only for the card", () => {
  const { state, events } = setup();
  const card = { id: "link", kind: "user_input", createdAt: now };
  state.item(updated(completed("a", { pendingRuntimeRequest: card })));
  wait(MINUTE);
  NodeAssert.deepEqual(ids(events), ["input:link"]);
  state.item(updated(completed("a")));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["input:link", "completed:run-a"]);
});

test("a request kind that sends no alert does not hold a finished run", () => {
  const { state, events } = setup();
  const refresh = { id: "auth", kind: "auth_refresh", createdAt: now };
  state.item(updated(completed("a", { pendingRuntimeRequest: refresh })));
  wait(5000);
  NodeAssert.deepEqual(ids(events), ["completed:run-a"]);
});

test("approvals, questions and failures do not wait", () => {
  const { state, events } = setup();
  for (const [id, kind] of [
    ["a", "command"],
    ["b", "user_input"],
  ]) {
    state.item(
      updated(row(id, { pendingRuntimeRequest: { id: `ask-${id}`, kind, createdAt: now } })),
    );
  }
  state.item(updated(completed("c", { status: "failed", pendingBackgroundTasks: [subagent] })));
  NodeAssert.deepEqual(ids(events), ["approval:ask-a", "input:ask-b", "failed:run-c"]);
});

test("switching off drops held runs and alerts at the end of every turn", () => {
  const { state, events } = setup();
  state.item(updated(completed("a", { pendingBackgroundTasks: [subagent] })));
  state.item(updated(completed("b")));
  state.setOnlyWhenDone(false);
  wait(MINUTE);
  NodeAssert.deepEqual(events, []);
  state.item(updated(completed("c", { pendingBackgroundTasks: [subagent] })));
  NodeAssert.deepEqual(ids(events), ["completed:run-c"]);
  state.item(updated(row("d", { pendingBackgroundTasks: [signIn] })));
  NodeAssert.deepEqual(ids(events), ["completed:run-c"]);
});
