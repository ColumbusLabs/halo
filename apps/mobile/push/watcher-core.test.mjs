import * as NodeAssert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import {
  WatchState,
  Publisher,
  createHeartbeat,
  selectPushDevices,
  validateConfig,
  acceptShellItem,
  hasReadOnlyScope,
  notificationText,
} from "./watcher-core.mjs";
const now = 1_800_000_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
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
const snapshot = (threads) => ({
  kind: "snapshot",
  snapshot: { snapshotSequence: 1, threads, archivedThreads: [] },
});
const updated = (thread, sequence = 2) => ({ kind: "thread.updated", sequence, thread });
const synced = { kind: "synchronized" };
function setup(threads = []) {
  const events = [];
  const state = new WatchState("env", (event) => events.push(event));
  state.begin();
  state.item(snapshot(threads));
  state.item(synced);
  return { state, events };
}
test("baseline suppresses historical records, emits root completion and ignores wake, stops, and children", () => {
  const old = row("old", {
    latestRunId: "oldrun",
    latestRunCompletedAt: now,
    status: "completed",
  });
  const { state, events } = setup([old]);
  state.item(updated(old));
  for (const t of [
    row("child", {
      lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "subagent" },
    }),
    row("wake", { latestRunBackgroundWake: true }),
    row("stop", { latestRunStopRequested: true }),
    row("workflow", { workflowRun: {} }),
  ])
    state.item(
      updated({ ...t, latestRunId: t.id, latestRunCompletedAt: now, status: "completed" }),
    );
  state.item(
    updated(row("root", { latestRunId: "run1", latestRunCompletedAt: now, status: "completed" })),
  );
  NodeAssert.deepEqual(
    events.map((x) => [x.kind, x.threadId, x.eventId]),
    [["completed", "root", "completed:run1"]],
  );
});
test("replay emits missed settled run and only final actionable child request", () => {
  const { state, events } = setup();
  state.begin();
  const child = row("child", {
    lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "subagent" },
  });
  state.item(
    updated(
      { ...child, pendingRuntimeRequest: { id: "resolved", kind: "command", createdAt: now } },
      2,
    ),
  );
  state.item(updated(child, 3));
  state.item(
    updated(
      row("root", { latestRunId: "missed", latestRunCompletedAt: now, status: "completed" }),
      4,
    ),
  );
  state.item(updated(row("root", { latestRunId: "next", status: "running" }), 5));
  state.item(
    updated(
      { ...child, pendingRuntimeRequest: { id: "pending", kind: "user_input", createdAt: now } },
      6,
    ),
  );
  NodeAssert.equal(events.length, 0);
  state.item(synced);
  NodeAssert.deepEqual(
    events.map((x) => [x.kind, x.targetThreadId ?? x.threadId, x.eventId]),
    [
      ["completed", "root", "completed:missed"],
      ["input", "child", "input:pending"],
    ],
  );
  NodeAssert.equal(events[1].threadId, "root");
});
test("interrupted catch-up keeps the committed cursor", () => {
  const { state } = setup();
  state.begin();
  state.item(updated(row("x"), 42));
  NodeAssert.equal(state.sequence, 1);
  state.begin();
  NodeAssert.equal(state.pendingSequence, 1);
});
test("unknown request types are ignored and snapshot gap avoids old events", () => {
  const { state, events } = setup();
  state.begin();
  state.item(
    snapshot([
      row("old", {
        latestRunId: "historic",
        latestRunCompletedAt: now - 10000,
        status: "completed",
        pendingRuntimeRequest: { id: "unknown", kind: "dynamic_tool_call", createdAt: now },
      }),
    ]),
  );
  state.item(synced);
  NodeAssert.equal(events.length, 0);
});
test("publisher sends minimal payload and accepts acknowledgement", async () => {
  let sent, acknowledged;
  const done = new Promise((resolve) => {
    acknowledged = resolve;
  });
  const p = new Publisher(
    { pushUrl: "https://example.com/v1/events", publishToken: "secret" },
    async (url, options) => {
      sent = { url, options };
      return { ok: true, status: 204 };
    },
    acknowledged,
  );
  p.enqueue({ eventId: "id", kind: "completed", occurredAt: now });
  await done;
  NodeAssert.equal(sent.options.headers.authorization, "Bearer secret");
  NodeAssert.deepEqual(JSON.parse(sent.options.body), {
    eventId: "id",
    kind: "completed",
    occurredAt: now,
  });
});
test("rejects insecure or remote T3 origins and insecure worker URLs", () => {
  const c = {
    origin: "http://127.0.0.1:3773",
    t3Token: "t",
    publishToken: "p",
    pushUrl: "https://worker.example/v1/events",
    environmentId: "e",
  };
  NodeAssert.equal(validateConfig(c), c);
  NodeAssert.throws(() => validateConfig({ ...c, pushUrl: "http://worker.example/v1/events" }));
  NodeAssert.throws(() => validateConfig({ ...c, origin: "http://example.com" }));
});
test("restart reconciles only recent unacknowledged snapshot state", () => {
  const events = [];
  const s = new WatchState("env", (e) => events.push(e), {
    initializedAt: now - 1000,
    acknowledged: ["completed:acked"],
  });
  s.begin();
  s.item(
    snapshot([
      row("a", { latestRunId: "acked", status: "completed", latestRunCompletedAt: now }),
      row("b", { latestRunId: "missed", status: "failed", latestRunCompletedAt: now }),
      row("c", { latestRunId: "old", status: "completed", latestRunCompletedAt: now - 5000 }),
    ]),
  );
  s.item(synced);
  NodeAssert.deepEqual(
    events.map((e) => e.eventId),
    ["failed:missed"],
  );
});
test("resolving a request cancels a queued delivery", () => {
  const cancelled = [];
  const s = new WatchState(
    "env",
    () => {},
    null,
    (id) => cancelled.push(id),
  );
  s.begin();
  s.item(snapshot([]));
  s.item(synced);
  const t = row("child", {
    lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "subagent" },
  });
  s.item(
    updated({ ...t, pendingRuntimeRequest: { id: "request", kind: "command", createdAt: now } }),
  );
  s.item(updated(t));
  NodeAssert.deepEqual(cancelled, ["approval:request"]);
});

test("fork completion and fork approval route to the fork; children route to lineage root", () => {
  const { state, events } = setup();
  const fork = row("fork", {
    lineage: {
      rootThreadId: "original",
      parentThreadId: "original",
      relationshipToParent: "fork",
    },
    latestRunId: "fork-run",
    latestRunCompletedAt: now,
    status: "completed",
    pendingRuntimeRequest: { id: "fork-request", kind: "command", createdAt: now },
  });
  state.item(updated(fork));
  NodeAssert.deepEqual(
    events.map((e) => [e.kind, e.threadId]),
    [
      ["completed", "fork"],
      ["approval", "fork"],
    ],
  );
});
test("old events are discarded both live and during restart snapshot", () => {
  const events = [];
  const s = new WatchState("env", (e) => events.push(e), {
    initializedAt: now - 3600000,
    acknowledged: [],
  });
  s.begin();
  s.item(
    snapshot([
      row("old", { latestRunId: "old", status: "completed", latestRunCompletedAt: now - 301000 }),
    ]),
  );
  s.item(synced);
  s.item(
    updated(
      row("other", {
        pendingRuntimeRequest: { id: "old-request", kind: "command", createdAt: now - 301000 },
      }),
    ),
  );
  NodeAssert.deepEqual(events, []);
});
test("thread removal cancels queued pending request during normal and catchup streams", () => {
  const cancelled = [];
  const s = new WatchState(
    "env",
    () => {},
    null,
    (id) => cancelled.push(id),
  );
  s.begin();
  s.item(snapshot([]));
  s.item(synced);
  const t = row("child", {
    lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "subagent" },
    pendingRuntimeRequest: { id: "request", kind: "command", createdAt: now },
  });
  s.item(updated(t));
  s.begin();
  s.item({ kind: "thread.removed", threadId: "child", sequence: 3 });
  s.item(synced);
  NodeAssert.deepEqual(cancelled, ["approval:request"]);
});

test("checkpoint is created only after an uninterrupted synchronized baseline", async () => {
  const events = [],
    saved = [];
  const state = new WatchState("env", (e) => events.push(e));
  const save = async () => saved.push(true);
  state.begin();
  await acceptShellItem(
    state,
    snapshot([
      row("historical", {
        latestRunId: "historic",
        status: "completed",
        latestRunCompletedAt: now,
      }),
    ]),
    save,
  );
  NodeAssert.equal(saved.length, 0);
  state.begin();
  await acceptShellItem(
    state,
    snapshot([
      row("historical", {
        latestRunId: "historic",
        status: "completed",
        latestRunCompletedAt: now,
      }),
    ]),
    save,
  );
  NodeAssert.equal(saved.length, 0);
  await acceptShellItem(state, synced, save);
  NodeAssert.equal(saved.length, 1);
  NodeAssert.deepEqual(events, []);
  state.item(
    updated(
      row("historical", {
        latestRunId: "historic",
        status: "completed",
        latestRunCompletedAt: now,
      }),
    ),
  );
  NodeAssert.deepEqual(events, []);
});
test("baseline checkpoint failure does not establish the baseline", async () => {
  const state = new WatchState("env", () => {});
  state.begin();
  state.item(snapshot([]));
  await NodeAssert.rejects(
    acceptShellItem(state, synced, async () => {
      throw new Error("disk error");
    }),
  );
  NodeAssert.equal(state.initialized, false);
});
test("session must have exactly orchestration read permission", () => {
  NodeAssert.equal(
    hasReadOnlyScope({ authenticated: true, permissions: ["orchestration:read"] }),
    true,
  );
  NodeAssert.equal(hasReadOnlyScope({ authenticated: true, scopes: ["orchestration:read"] }), true);
  NodeAssert.equal(
    hasReadOnlyScope({
      authenticated: true,
      scopes: ["orchestration:read"],
      permissions: ["orchestration:read", "filesystem:read"],
    }),
    false,
  );
  NodeAssert.equal(
    hasReadOnlyScope({ authenticated: false, permissions: ["orchestration:read"] }),
    false,
  );
});

const completed = (id, at = now, extra = {}) =>
  row(id, { latestRunId: id, status: "completed", latestRunCompletedAt: at, ...extra });

const requestRow = (id, extra = {}) =>
  row(id, {
    pendingRuntimeRequest: { id: `ask-${id}`, kind: "command", createdAt: now },
    ...extra,
  });

test("first checkpoint suppresses baselined IDs across restart while retaining newer work", async () => {
  const checkpoint = { initializedAt: now - 15_000, acknowledged: [] };
  const events = [];
  const state = new WatchState("env", (event) => events.push(event.eventId));
  state.item(snapshot([completed("during-launch", now - 10_000)]));
  state.item(updated(completed("during-sync", now - 5000)));
  await acceptShellItem(state, synced, async (ids) => {
    checkpoint.acknowledged = ids;
  });
  NodeAssert.deepEqual(checkpoint.acknowledged, ["completed:during-launch"]);
  NodeAssert.deepEqual(events, ["completed:during-sync"]);
  const recovered = [];
  const restarted = new WatchState("env", (event) => recovered.push(event.eventId), checkpoint);
  restarted.item(
    snapshot([completed("during-launch", now - 10_000), completed("during-sync", now - 5000)]),
  );
  restarted.item(synced);
  NodeAssert.deepEqual(recovered, ["completed:during-sync"]);
});

test("replay suppresses completions for removed threads and retains restored requests", () => {
  const deliveries = [];
  const cancellations = [];
  const state = new WatchState(
    "env",
    (event) => deliveries.push(event.eventId),
    null,
    (id) => cancellations.push(id),
  );
  state.item(snapshot([]));
  state.item(synced);
  state.item(updated(requestRow("restore")));
  state.begin();
  state.item(updated(completed("deleted"), 3));
  state.item({ kind: "thread.removed", location: "active", threadId: "deleted", sequence: 4 });
  state.item(updated(completed("restore"), 5));
  state.item({ kind: "thread.removed", location: "active", threadId: "restore", sequence: 6 });
  state.item({ ...updated(requestRow("deleted"), 7), location: "archive" });
  state.item(updated(requestRow("restore"), 8));
  state.item(synced);
  NodeAssert.deepEqual(deliveries, ["approval:ask-restore"]);
  NodeAssert.deepEqual(cancellations, []);
  NodeAssert.equal(state.sequence, 8);
});

test("only a synchronized full snapshot cancels requests missing from the active shell", () => {
  const cancellations = [];
  const state = new WatchState(
    "env",
    () => {},
    null,
    (id) => cancellations.push(id),
  );
  state.item(snapshot([]));
  state.item(synced);
  state.item(updated(requestRow("missing"), 2));
  state.item(updated(requestRow("retained"), 3));
  const fullSnapshot = {
    kind: "snapshot",
    snapshot: {
      snapshotSequence: 5,
      threads: [requestRow("retained")],
      archivedThreads: [requestRow("missing")],
    },
  };
  const enrichment = {
    kind: "snapshot",
    resolvedRepositoryIdentityRoots: [],
    snapshot: { snapshotSequence: 99, threads: [], archivedThreads: [] },
  };
  state.item(enrichment);
  NodeAssert.equal(state.snapshotReplay, false);
  state.begin();
  state.item(fullSnapshot);
  state.item(enrichment);
  NodeAssert.deepEqual(cancellations, []);
  state.begin();
  state.item(enrichment);
  state.item(synced);
  NodeAssert.deepEqual(cancellations, []);
  NodeAssert.equal(state.sequence, 3);
  state.begin();
  state.item(fullSnapshot);
  state.item(enrichment);
  state.item(synced);
  NodeAssert.deepEqual(cancellations, ["approval:ask-missing"]);
  NodeAssert.deepEqual([...state.pending.keys()], ["retained"]);
  NodeAssert.equal(state.sequence, 5);
});

test("request alerts target the owning thread and retain the prior receipt key for subagents", () => {
  const { state, events } = setup();
  state.item(
    updated(
      requestRow("fork", {
        lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "fork" },
      }),
    ),
  );
  state.item(
    updated(
      requestRow("child", {
        lineage: {
          rootThreadId: "root",
          parentThreadId: "fork",
          relationshipToParent: "subagent",
        },
      }),
    ),
  );
  state.item(
    updated(
      requestRow("side", {
        lineage: {
          rootThreadId: "root",
          parentThreadId: "fork",
          relationshipToParent: "fork",
          sideChat: true,
        },
      }),
    ),
  );
  state.item(
    updated(
      requestRow("step", {
        lineage: {
          rootThreadId: "step",
          parentThreadId: null,
          relationshipToParent: null,
          workflowStep: true,
        },
      }),
    ),
  );
  NodeAssert.deepEqual(
    events.map(({ threadId, targetThreadId }) => [threadId, targetThreadId ?? threadId]),
    [
      ["fork", "fork"],
      ["root", "child"],
      ["side", "side"],
      ["step", "step"],
    ],
  );
});

test("rejected queue admission leaves the event eligible to be observed again", () => {
  const attempted = [];
  const state = new WatchState("env", ({ eventId }) => {
    attempted.push(eventId);
    return attempted.length > 1;
  });
  state.item(snapshot([]));
  state.item(synced);
  const update = updated(requestRow("overflow"));
  for (let index = 0; index < 3; index++) state.item(update);
  NodeAssert.deepEqual(attempted, ["approval:ask-overflow", "approval:ask-overflow"]);
});

const settlePublisher = () => new Promise(setImmediate);
const publisherConfig = { pushUrl: "https://worker.example/v1/events", publishToken: "fixture" };
const publishEvent = (eventId, kind = "completed") => ({ eventId, kind, occurredAt: now });

test("scheduled-task alerts require opt-in, including subagent requests and runs in mixed chats", async () => {
  const sent = [];
  const publisher = new Publisher(publisherConfig, async (_url, { body }) => {
    sent.push(JSON.parse(body));
    return new Response(null, { status: 204 });
  });
  const state = new WatchState("env", (event) => publisher.enqueue(event));
  state.begin();
  state.item(snapshot([]));
  state.item(synced);

  const reportAutomationRun = (suffix) => {
    state.item(updated(completed(`job-${suffix}`, now, { latestRunAutomation: true })));
    state.item(
      updated(
        row(`failed-job-${suffix}`, {
          latestRunId: `failed-job-${suffix}`,
          latestRunCompletedAt: now,
          status: "failed",
          automationThread: true,
        }),
      ),
    );
    state.item(updated(requestRow(`job-request-${suffix}`, { latestRunAutomation: true })));
    state.item(
      updated(
        row(`child-${suffix}`, {
          latestRunAutomation: false,
          lineage: {
            rootThreadId: `job-request-${suffix}`,
            parentThreadId: `job-request-${suffix}`,
            relationshipToParent: "subagent",
          },
          pendingRuntimeRequest: { id: `ask-child-${suffix}`, kind: "user_input", createdAt: now },
        }),
      ),
    );
  };

  reportAutomationRun("muted");
  state.item(
    updated(completed("manual", now, { latestRunAutomation: false, automationThread: true })),
  );
  state.item(
    updated(
      row("manual-fork", {
        latestRunAutomation: false,
        lineage: {
          rootThreadId: "job-request-muted",
          parentThreadId: "job-request-muted",
          relationshipToParent: "fork",
        },
      }),
    ),
  );
  state.item(
    updated(
      requestRow("manual-fork-child", {
        lineage: {
          rootThreadId: "job-request-muted",
          parentThreadId: "manual-fork",
          relationshipToParent: "subagent",
        },
      }),
    ),
  );
  await settlePublisher();
  NodeAssert.deepEqual(
    sent.map(({ eventId }) => eventId),
    ["completed:manual", "approval:ask-manual-fork-child"],
  );

  publisher.setAutomationNotifications(true);
  reportAutomationRun("muted");
  reportAutomationRun("enabled");
  await settlePublisher();
  NodeAssert.deepEqual(
    sent.slice(2).map(({ eventId }) => eventId),
    [
      "completed:job-enabled",
      "failed:failed-job-enabled",
      "approval:ask-job-request-enabled",
      "input:ask-child-enabled",
    ],
  );
  NodeAssert.equal(
    sent.some((event) => "automation" in event),
    false,
  );
});

test("disabling automation alerts aborts queued automation delivery while other alerts continue", async () => {
  const attempted = [];
  let automationSignal;
  const publisher = new Publisher(publisherConfig, async (_url, { body, signal }) => {
    const { eventId } = JSON.parse(body);
    attempted.push(eventId);
    if (eventId === "job-active") {
      automationSignal = signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    }
    return new Response(null, { status: 204 });
  });
  publisher.setAutomationNotifications(true);
  publisher.enqueue({ ...publishEvent("job-active", "approval"), automation: true });
  publisher.enqueue({ ...publishEvent("job-queued", "failed"), automation: true });
  publisher.enqueue(publishEvent("manual"));
  publisher.setAutomationNotifications(false);
  NodeAssert.equal(automationSignal.aborted, true);
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["job-active", "manual"]);
});

test("a leased retry waits for Retry-After while later alerts are delivered", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
  const attempted = [];
  const acknowledged = [];
  const publisher = new Publisher(
    publisherConfig,
    async (_url, { body }) => {
      const { eventId } = JSON.parse(body);
      attempted.push(eventId);
      return attempted.length === 1
        ? new Response(null, { status: 409, headers: { "Retry-After": "12" } })
        : new Response(null, { status: 200 });
    },
    (id) => acknowledged.push(id),
  );
  publisher.enqueue(publishEvent("leased"));
  await settlePublisher();
  publisher.enqueue(publishEvent("approval", "approval"));
  await settlePublisher();
  NodeAssert.deepEqual(acknowledged, ["approval"]);
  vi.advanceTimersByTime(11_999);
  NodeAssert.deepEqual(attempted, ["leased", "approval"]);
  vi.advanceTimersByTime(1);
  await settlePublisher();
  NodeAssert.deepEqual(acknowledged, ["approval", "leased"]);
});

test("transport retry yields to newer events and expires without a last-minute send", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
  const attempted = [];
  const publisher = new Publisher(publisherConfig, async (_url, { body }) => {
    const { eventId } = JSON.parse(body);
    attempted.push(eventId);
    if (eventId === "offline") throw new Error("offline");
    return new Response(null, { status: 200 });
  });
  publisher.enqueue({ ...publishEvent("offline"), occurredAt: now - 299_500 });
  publisher.enqueue(publishEvent("healthy"));
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["offline", "healthy"]);
  vi.advanceTimersByTime(500);
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["offline", "healthy"]);
  NodeAssert.equal(publisher.queue.size, 0);
});

test("disconnected watcher aborts an in-flight request and waits for reconciliation", async () => {
  const attempted = [];
  let signal;
  const publisher = new Publisher(publisherConfig, async (_url, options) => {
    const { eventId } = JSON.parse(options.body);
    attempted.push(eventId);
    if (eventId === "stale") {
      signal = options.signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    }
    return new Response(null, { status: 200 });
  });
  publisher.enqueue(publishEvent("stale", "approval"));
  publisher.setRequestsPaused(true);
  NodeAssert.equal(signal.aborted, true);
  publisher.enqueue(publishEvent("retained", "input"));
  publisher.enqueue(publishEvent("completed"));
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["stale", "completed"]);
  publisher.cancel("stale");
  publisher.setRequestsPaused(false);
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["stale", "completed", "retained"]);
});

test("new alerts go before an eligible retry after another request held the connection", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
  const attempted = [];
  let release;
  const publisher = new Publisher(publisherConfig, async (_url, { body }) => {
    const { eventId } = JSON.parse(body);
    attempted.push(eventId);
    if (attempted.length === 1) return new Response(null, { status: 503 });
    if (eventId === "slow")
      return new Promise((resolve) => {
        release = resolve;
      });
    return new Response(null, { status: 200 });
  });
  publisher.enqueue(publishEvent("retry"));
  await settlePublisher();
  publisher.enqueue(publishEvent("slow"));
  publisher.enqueue(publishEvent("new"));
  vi.advanceTimersByTime(1500);
  release(new Response(null, { status: 200 }));
  await settlePublisher();
  NodeAssert.deepEqual(attempted, ["retry", "slow", "new", "retry"]);
});

test("a hidden pending request can alert if it becomes the shell summary again", () => {
  const queued = new Set();
  const events = [];
  const state = new WatchState(
    "env",
    ({ eventId }) => {
      events.push(eventId);
      queued.add(eventId);
      return true;
    },
    null,
    (id) => queued.delete(id),
  );
  state.item(snapshot([]));
  state.item(synced);
  const first = requestRow("thread");
  const second = requestRow("thread", {
    pendingRuntimeRequest: { id: "second", kind: "command", createdAt: now },
  });
  state.item(updated(first, 2));
  state.item(updated(second, 3));
  state.item(updated(first, 4));
  NodeAssert.deepEqual(events, ["approval:ask-thread", "approval:second", "approval:ask-thread"]);
  queued.delete("approval:ask-thread");
  state.item(updated(row("thread"), 5));
  state.item(updated(first, 6));
  NodeAssert.equal(events.length, 3);
});

test("large workspace full snapshot replay avoids catchup_capacity and reconciles pending and fresh runs", () => {
  const events = [];
  const cancellations = [];
  const state = new WatchState(
    "env",
    (event) => events.push(event.eventId),
    null,
    (id) => cancellations.push(id),
  );
  const idleThreads = Array.from({ length: 4998 }, (_, index) =>
    index % 2 === 0
      ? completed(`historic-${index}`, now - 600_000)
      : row(`subagent-${index}`, {
          lineage: {
            rootThreadId: `historic-${index - 1}`,
            parentThreadId: `historic-${index - 1}`,
            relationshipToParent: "subagent",
          },
          latestRunId: `subrun-${index}`,
          latestRunCompletedAt: now,
          status: "completed",
        }),
  );
  state.begin();
  state.item(
    snapshot([
      ...idleThreads,
      requestRow("vanished"),
      requestRow("cleared"),
      requestRow("retained"),
    ]),
  );
  state.item(synced);
  NodeAssert.deepEqual(events, []);

  state.begin();
  state.item({
    kind: "snapshot",
    snapshot: {
      snapshotSequence: 2,
      threads: [
        ...idleThreads,
        row("cleared"),
        requestRow("retained"),
        completed("fresh-root", now),
      ],
      archivedThreads: [],
    },
  });
  state.item(synced);

  NodeAssert.deepEqual(events, ["completed:fresh-root"]);
  NodeAssert.deepEqual(cancellations.toSorted(), ["approval:ask-cleared", "approval:ask-vanished"]);
  NodeAssert.deepEqual([...state.pending.keys()], ["retained"]);
});

test("publisher cancels unread response bodies across success, retry, and rejection", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
  const cancelled = [];
  const makeResponse = (status, label) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    body: {
      cancel: async () => {
        cancelled.push(label);
      },
    },
  });
  const responses = [
    makeResponse(200, "ok"),
    makeResponse(503, "retry"),
    makeResponse(400, "reject"),
  ];
  const publisher = new Publisher(publisherConfig, async () => responses.shift());
  publisher.enqueue(publishEvent("one"));
  publisher.enqueue(publishEvent("two"));
  publisher.enqueue(publishEvent("three"));
  await settlePublisher();
  NodeAssert.deepEqual(cancelled, ["ok", "retry", "reject"]);
});
test("notification text turns markdown into one short plain line", () => {
  NodeAssert.equal(
    notificationText("## Done\n\n- Added **clamp** in `math.ts`\n- See [docs](https://x.y)", 160),
    "Done Added clamp in math.ts See docs",
  );
  NodeAssert.equal(notificationText("```ts\nconst a = 1;\n```\n", 160), null);
  NodeAssert.equal(notificationText("snake_case_name stays", 160), "snake_case_name stays");
  const long = notificationText("word ".repeat(60), 40);
  NodeAssert.ok(Array.from(long).length <= 40);
  NodeAssert.ok(long.endsWith("…"));
  NodeAssert.equal(notificationText("😀😀😀😀 abcdefghijklmnop", 12), "😀😀😀😀 abcdef…");
});
test("alerts carry the thread title, a failure's error, and where to read a completion's reply", () => {
  const { state, events } = setup();
  state.item({
    kind: "project.updated",
    sequence: 3,
    project: { id: "proj", title: "Halo app" },
  });
  state.item(
    updated(
      row("done", {
        title: "Fix the **drawer**",
        latestRunId: "run-done",
        latestRunCompletedAt: now,
        status: "completed",
      }),
      4,
    ),
  );
  state.item(
    updated(
      row("fresh", {
        title: "New thread",
        projectId: "proj",
        latestRunId: "run-fresh",
        latestRunCompletedAt: now,
        status: "failed",
        lastError: "Usage limit reached. Try again at 5pm.",
      }),
      5,
    ),
  );
  state.item(
    updated(
      row("orphan", {
        title: "New thread",
        projectId: "unknown",
        latestRunId: "run-orphan",
        latestRunCompletedAt: now,
        status: "completed",
      }),
      6,
    ),
  );
  NodeAssert.deepEqual(
    events.map(({ eventId, title, preview, reply }) => ({ eventId, title, preview, reply })),
    [
      {
        eventId: "completed:run-done",
        title: "Fix the drawer",
        preview: undefined,
        reply: { threadId: "done", runId: "run-done" },
      },
      {
        eventId: "failed:run-fresh",
        title: "Halo app",
        preview: "Usage limit reached. Try again at 5pm.",
        reply: undefined,
      },
      {
        eventId: "completed:run-orphan",
        title: undefined,
        preview: undefined,
        reply: { threadId: "orphan", runId: "run-orphan" },
      },
    ],
  );
});
test("monitoring Halo acknowledges only successful completions locally", async () => {
  const sent = [];
  const acknowledged = [];
  const publisher = new Publisher(
    { previews: false },
    async (_url, options) => {
      sent.push(JSON.parse(options.body).kind);
      return { ok: true, status: 204 };
    },
    (id) => acknowledged.push(id),
    undefined,
    { isMonitoringHalo: async () => true },
  );
  for (const kind of ["completed", "failed", "approval", "input"]) {
    const entry = { event: { eventId: kind, kind, occurredAt: now } };
    publisher.queue.set(kind, entry);
    await publisher.publish(entry);
  }
  NodeAssert.deepEqual(sent, ["failed", "approval", "input"]);
  NodeAssert.deepEqual(acknowledged, ["completed", "failed", "approval", "input"]);
  NodeAssert.equal(publisher.queue.size, 0);
});

test("publisher adds the final reply, and sends only routing fields with previews off", async () => {
  const send = async (config, describe) => {
    let body;
    const done = new Promise((resolve) => {
      const p = new Publisher(
        { pushUrl: "https://example.com/v1/events", publishToken: "secret", ...config },
        async (_url, options) => {
          body = JSON.parse(options.body);
          return { ok: true, status: 204 };
        },
        resolve,
        describe,
      );
      p.enqueue({
        eventId: "completed:r",
        kind: "completed",
        occurredAt: now,
        title: "Fix the drawer",
        reply: { threadId: "t", runId: "r" },
      });
    });
    await done;
    return body;
  };
  const reads = [];
  NodeAssert.deepEqual(
    await send({}, async (reply) => {
      reads.push(reply);
      return "I enlarged the **drawer** rows.";
    }),
    {
      eventId: "completed:r",
      kind: "completed",
      occurredAt: now,
      title: "Fix the drawer",
      preview: "I enlarged the drawer rows.",
    },
  );
  NodeAssert.deepEqual(reads, [{ threadId: "t", runId: "r" }]);
  NodeAssert.deepEqual(
    await send({}, async () => {
      throw new Error("socket closed");
    }),
    { eventId: "completed:r", kind: "completed", occurredAt: now, title: "Fix the drawer" },
  );
  let readWithPreviewsOff = false;
  NodeAssert.deepEqual(
    await send({ previews: false }, async () => {
      readWithPreviewsOff = true;
      return "secret reply";
    }),
    { eventId: "completed:r", kind: "completed", occurredAt: now },
  );
  NodeAssert.equal(readWithPreviewsOff, false);
});
test("previews setting must be a boolean", () => {
  const base = {
    origin: "http://127.0.0.1:3773",
    t3Token: "t",
    publishToken: "p",
    pushUrl: "https://worker.example/v1/events",
    environmentId: "env",
  };
  NodeAssert.doesNotThrow(() => validateConfig({ ...base, previews: false }));
  NodeAssert.throws(() => validateConfig({ ...base, previews: "no" }), /previews/);
});

test("selectPushDevices filters stale or foreign entries, sorts newest first, and caps at 10", () => {
  const day = 24 * 60 * 60 * 1000;
  const devices = [
    {
      deviceId: "stale",
      token: "ff".repeat(32),
      apsEnvironment: "production",
      bundleId: "com.columbuslabs.halo",
      updatedAt: now - 30 * day - 1,
    },
    {
      deviceId: "foreign-topic",
      token: "ee".repeat(32),
      apsEnvironment: "production",
      bundleId: "com.other.app",
      updatedAt: now,
    },
    ...Array.from({ length: 12 }, (_, index) => ({
      deviceId: `dev-${index}`,
      token: index.toString(16).padStart(2, "0").repeat(32).toUpperCase(),
      apsEnvironment: index % 2 === 0 ? "production" : "sandbox",
      bundleId:
        index % 3 === 0
          ? "com.columbuslabs.halo"
          : index % 3 === 1
            ? "com.columbuslabs.halo.preview"
            : "com.columbuslabs.halo.dev",
      updatedAt: now - (12 - index) * 1_000,
    })),
  ];

  const selected = selectPushDevices({ version: 1, devices }, now);
  NodeAssert.equal(selected.length, 10);
  NodeAssert.deepEqual(selected[0], {
    token: "0b".repeat(32),
    environment: "sandbox",
    topic: "com.columbuslabs.halo.dev",
  });
  NodeAssert.equal(selected[9].token, "02".repeat(32));
  NodeAssert.deepEqual(selectPushDevices(null, now), []);
});

test("publisher attaches devices only when non-empty and prunes invalidTokens from responses", async () => {
  const sentBodies = [];
  const pruned = [];
  const token1 = "aa".repeat(32);
  const token2 = "bb".repeat(32);
  let currentDevices = [
    { token: token1, environment: "production", topic: "com.columbuslabs.halo" },
    { token: token2, environment: "sandbox", topic: "com.columbuslabs.halo.dev" },
  ];
  const acknowledged = [];

  const publisher = new Publisher(
    publisherConfig,
    async (_url, options) => {
      sentBodies.push(JSON.parse(options.body));
      if (sentBodies.length === 1) {
        return new Response(JSON.stringify({ status: "sent", invalidTokens: [token2] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ status: "sent" }), { status: 200 });
    },
    (id) => acknowledged.push(id),
    async () => null,
    {
      readDevices: async () => currentDevices,
      pruneDevices: async (tokens) => {
        pruned.push(tokens);
        currentDevices = [];
      },
    },
  );

  publisher.enqueue(publishEvent("first"));
  await settlePublisher();
  publisher.enqueue(publishEvent("second"));
  await settlePublisher();

  NodeAssert.deepEqual(sentBodies[0].devices, [
    { token: token1, environment: "production", topic: "com.columbuslabs.halo" },
    { token: token2, environment: "sandbox", topic: "com.columbuslabs.halo.dev" },
  ]);
  NodeAssert.equal(Object.hasOwn(sentBodies[1], "devices"), false);
  NodeAssert.deepEqual(pruned, [[token2]]);
  NodeAssert.deepEqual(acknowledged, ["first", "second"]);
});

test("publisher resends without devices once when an older Worker rejects them", async () => {
  const sentBodies = [];
  const acknowledged = [];
  const token = "cc".repeat(32);
  const publisher = new Publisher(
    publisherConfig,
    async (_url, options) => {
      const body = JSON.parse(options.body);
      sentBodies.push(body);
      return Object.hasOwn(body, "devices")
        ? new Response(JSON.stringify({ error: "invalid_event" }), { status: 400 })
        : new Response(JSON.stringify({ status: "sent" }), { status: 200 });
    },
    (id) => acknowledged.push(id),
    async () => null,
    {
      readDevices: async () => [
        { token, environment: "production", topic: "com.columbuslabs.halo" },
      ],
    },
  );

  publisher.enqueue(publishEvent("legacy"));
  await settlePublisher();

  NodeAssert.equal(sentBodies.length, 2);
  NodeAssert.equal(Object.hasOwn(sentBodies[0], "devices"), true);
  NodeAssert.equal(Object.hasOwn(sentBodies[1], "devices"), false);
  NodeAssert.deepEqual(acknowledged, ["legacy"]);
});

test("validateConfig accepts optional boolean offlineAlerts and rejects non-booleans", () => {
  const base = {
    origin: "http://127.0.0.1:3773",
    t3Token: "t",
    publishToken: "p",
    pushUrl: "https://worker.example/v1/events",
    environmentId: "env",
  };
  NodeAssert.doesNotThrow(() => validateConfig(base));
  NodeAssert.doesNotThrow(() => validateConfig({ ...base, offlineAlerts: true }));
  NodeAssert.doesNotThrow(() => validateConfig({ ...base, offlineAlerts: false }));
  NodeAssert.throws(
    () => validateConfig({ ...base, offlineAlerts: "false" }),
    /offlineAlerts must be true or false/,
  );
  NodeAssert.throws(
    () => validateConfig({ ...base, offlineAlerts: 0 }),
    /offlineAlerts must be true or false/,
  );
});

test("createHeartbeat beats only while active, posts devices, and manages its interval", async () => {
  let active = false;
  const requests = [];
  const token = "aa".repeat(32);
  let devices = [{ token, environment: "production", topic: "com.columbuslabs.halo" }];
  let intervalFn = null;
  let clearedId = null;
  const fakeTimer = { id: 1 };

  const hb = createHeartbeat({
    config: {
      pushUrl: "https://worker.example/v1/events",
      publishToken: "secret",
      environmentId: "env-1",
    },
    fetchImpl: async (url, opts) => {
      requests.push({ url: url.toString(), headers: opts.headers, body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    readDevices: async () => devices,
    isActive: () => active,
    intervalMs: 60_000,
    logger: { log: () => {}, error: () => {} },
    setIntervalImpl: (fn) => {
      intervalFn = fn;
      return fakeTimer;
    },
    clearIntervalImpl: (id) => {
      clearedId = id;
    },
  });

  hb.start();
  await settlePublisher();
  NodeAssert.equal(requests.length, 0);

  active = true;
  await hb.beat();
  NodeAssert.equal(requests.length, 1);
  NodeAssert.equal(requests[0].url, "https://worker.example/v1/heartbeat");
  NodeAssert.equal(requests[0].headers.authorization, "Bearer secret");
  NodeAssert.deepEqual(requests[0].body, {
    environmentId: "env-1",
    sentAt: now,
    devices,
  });

  // Interval beat omits devices when empty.
  devices = [];
  intervalFn();
  await settlePublisher();
  NodeAssert.equal(requests.length, 2);
  NodeAssert.deepEqual(requests[1].body, {
    environmentId: "env-1",
    sentAt: now,
  });

  hb.stop();
  NodeAssert.equal(clearedId, fakeTimer);
});

test("createHeartbeat latches on 404, logs once, and sendStopping ignores the latch", async () => {
  const logs = [];
  const requests = [];
  const hb = createHeartbeat({
    config: {
      pushUrl: "https://worker.example/v1/events",
      publishToken: "secret",
      environmentId: "env-1",
    },
    fetchImpl: async (url, opts) => {
      requests.push({ url: url.toString(), body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    },
    isActive: () => true,
    logger: { log: (m) => logs.push(m), error: () => {} },
  });

  await hb.beat();
  await hb.beat();
  NodeAssert.equal(requests.length, 1);
  NodeAssert.deepEqual(logs, ["Notification endpoint does not support heartbeats yet"]);

  await hb.sendStopping(1500);
  NodeAssert.equal(requests.length, 2);
  NodeAssert.deepEqual(requests[1].body, {
    environmentId: "env-1",
    sentAt: now,
    stopping: true,
  });
});

test("createHeartbeat prunes invalidTokens on 200 and rate-limits error logs", async () => {
  const pruned = [];
  const errors = [];
  const deadToken = "bb".repeat(32);
  let mode = "prune";

  const hb = createHeartbeat({
    config: {
      pushUrl: "https://worker.example/v1/events",
      publishToken: "secret",
      environmentId: "env-1",
    },
    fetchImpl: async () => {
      if (mode === "prune") {
        return new Response(JSON.stringify({ ok: true, invalidTokens: [deadToken] }), {
          status: 200,
        });
      }
      throw new Error("network down");
    },
    pruneDevices: async (tokens) => {
      pruned.push(tokens);
    },
    isActive: () => true,
    logger: { log: () => {}, error: (m) => errors.push(m) },
  });

  await hb.beat();
  NodeAssert.deepEqual(pruned, [[deadToken]]);
  NodeAssert.equal(errors.length, 0);

  mode = "fail";
  for (let i = 0; i < 11; i += 1) {
    await hb.beat();
  }
  NodeAssert.equal(errors.length, 2);
});

test("approval events include requestKind while completed and input events omit it", () => {
  const { state, events } = setup();
  state.item(
    updated(
      row("approval-thread", {
        pendingRuntimeRequest: { id: "req-cmd", kind: "command", createdAt: now },
      }),
      2,
    ),
  );
  state.item(
    updated(
      row("input-thread", {
        pendingRuntimeRequest: { id: "req-input", kind: "user_input", createdAt: now },
      }),
      3,
    ),
  );
  state.item(updated(completed("done-thread"), 4));

  NodeAssert.equal(events.length, 3);
  NodeAssert.equal(events[0].kind, "approval");
  NodeAssert.equal(events[0].requestKind, "command");
  NodeAssert.equal(events[1].kind, "input");
  NodeAssert.equal(Object.hasOwn(events[1], "requestKind"), false);
  NodeAssert.equal(events[2].kind, "completed");
  NodeAssert.equal(Object.hasOwn(events[2], "requestKind"), false);
});
