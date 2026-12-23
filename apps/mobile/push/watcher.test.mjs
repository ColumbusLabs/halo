import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, test, vi } from "vitest";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { WatchState, WatcherError } from "./watcher-core.mjs";
import {
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  createCheckpointStore,
  createFailureLog,
  createTimestampedLogger,
  finalReplyText,
  readFinalReply,
  handleShellItem,
  loadCheckpoint,
  loadWatcherConfig,
  pruneRegisteredDevices,
  readAuthResponse,
  readRegisteredDevices,
  resolveDevicesPath,
  runWatcherLoop,
  runWatcherStep,
  watchNotificationSettings,
} from "./watcher.mjs";

const now = 1_800_000_000_000;
const validConfig = {
  origin: "http://127.0.0.1:3773",
  t3Token: "read-only-token",
  publishToken: "worker-secret",
  pushUrl: "https://worker.example/v1/events",
  environmentId: "env-1",
};

const tempDirs = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "halo-watcher-test-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
});

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    await NodeFSP.rm(tempDirs.pop(), { recursive: true, force: true });
  }
});

test("loadWatcherConfig validates config file and rejects missing path", async () => {
  await NodeAssert.rejects(() => loadWatcherConfig(undefined), /HALO_PUSH_CONFIG/);
  const dir = await makeTempDir();
  const configPath = NodePath.join(dir, "config.json");
  await NodeFSP.writeFile(configPath, JSON.stringify(validConfig));
  NodeAssert.deepEqual(await loadWatcherConfig(configPath), validConfig);
});

it.effect(
  "notification settings track snapshots and updates, and only automation resets on failure",
  () =>
    Effect.gen(function* () {
      const enabled = [];
      const onlyWhenDone = [];
      const client = {
        subscribeServerConfig: () =>
          Stream.concat(
            Stream.fromIterable([
              { type: "snapshot", config: { settings: {} } },
              {
                type: "settingsUpdated",
                payload: { settings: { haloAutomationNotifications: true } },
              },
              { type: "providerStatuses" },
              {
                type: "settingsUpdated",
                payload: {
                  settings: { haloAutomationNotifications: false, haloNotifyOnlyWhenDone: false },
                },
              },
              {
                type: "settingsUpdated",
                payload: {
                  settings: { haloAutomationNotifications: true, haloNotifyOnlyWhenDone: false },
                },
              },
            ]),
            Stream.fail(new Error("connection closed")),
          ),
      };
      const ready = yield* Deferred.make();
      yield* watchNotificationSettings(
        client,
        {
          setAutomation: (value) => enabled.push(value),
          setOnlyWhenDone: (value) => onlyWhenDone.push(value),
        },
        ready,
      );
      NodeAssert.equal(yield* Deferred.isDone(ready), true);
      NodeAssert.deepEqual(enabled, [false, true, false, true, false]);
      NodeAssert.deepEqual(onlyWhenDone, [true, true, false, false]);
    }),
);

test("loadCheckpoint handles fresh ENOENT, valid persisted state, and invalid payloads", async () => {
  const dir = await makeTempDir();
  const statePath = NodePath.join(dir, "config.json.state");

  const fresh = await loadCheckpoint(statePath, "env-1");
  NodeAssert.equal(fresh.isFresh, true);
  NodeAssert.deepEqual(fresh.checkpoint, {
    initializedAt: now,
    acknowledged: [],
    environmentId: "env-1",
  });

  await NodeFSP.writeFile(
    statePath,
    JSON.stringify({
      environmentId: "env-1",
      initializedAt: now - 5_000,
      acknowledged: ["completed:r1"],
    }),
  );
  const existing = await loadCheckpoint(statePath, "env-1");
  NodeAssert.equal(existing.isFresh, false);
  NodeAssert.deepEqual(existing.checkpoint, {
    initializedAt: now - 5_000,
    acknowledged: ["completed:r1"],
    environmentId: "env-1",
  });

  await NodeFSP.writeFile(
    statePath,
    JSON.stringify({ environmentId: "wrong-env", initializedAt: now, acknowledged: [] }),
  );
  await NodeAssert.rejects(() => loadCheckpoint(statePath, "env-1"), /Invalid checkpoint/);
});

test("createCheckpointStore writes atomically with link on first create and rename on retry", async () => {
  const dir = await makeTempDir();
  const statePath = NodePath.join(dir, "config.json.state");
  const initial = { initializedAt: now, acknowledged: [], environmentId: "env-1" };
  const store = createCheckpointStore(statePath, initial, true);

  let emitAttempts = 0;
  const state = new WatchState("env-1", () => {
    emitAttempts += 1;
    if (emitAttempts === 1) throw new Error("transient downstream error");
    return true;
  });
  const pausedHistory = [];
  const publisher = { setRequestsPaused: (paused) => pausedHistory.push(paused) };
  const logger = { log: () => {}, error: () => {} };

  const snapshot = {
    kind: "snapshot",
    snapshot: {
      snapshotSequence: 1,
      threads: [
        {
          id: "t-old",
          lineage: { rootThreadId: "t-old", parentThreadId: null, relationshipToParent: null },
          latestRunId: "old-run",
          latestRunCompletedAt: now,
          status: "completed",
          pendingRuntimeRequest: null,
        },
      ],
      archivedThreads: [],
    },
  };
  const liveUpdate = {
    kind: "thread.updated",
    sequence: 2,
    thread: {
      id: "t-new",
      lineage: { rootThreadId: "t-new", parentThreadId: null, relationshipToParent: null },
      latestRunId: "new-run",
      latestRunCompletedAt: now,
      status: "completed",
      pendingRuntimeRequest: null,
    },
  };

  state.begin();
  await handleShellItem(state, snapshot, store, publisher, logger);
  await handleShellItem(state, liveUpdate, store, publisher, logger);
  await NodeAssert.rejects(
    () => handleShellItem(state, { kind: "synchronized" }, store, publisher, logger),
    /transient downstream error/,
  );

  NodeAssert.equal(state.initialized, false);
  NodeAssert.equal(store.isFresh, false);
  const firstStat = await NodeFSP.stat(statePath);
  NodeAssert.equal(firstStat.mode & 0o777, 0o600);

  // Retry after downstream throw must rename instead of failing with EEXIST on link().
  state.begin();
  await handleShellItem(state, snapshot, store, publisher, logger);
  await handleShellItem(state, liveUpdate, store, publisher, logger);
  await handleShellItem(state, { kind: "synchronized" }, store, publisher, logger);

  NodeAssert.equal(state.initialized, true);
  NodeAssert.deepEqual(pausedHistory, [false]);
  const persisted = JSON.parse(await NodeFSP.readFile(statePath, "utf8"));
  NodeAssert.deepEqual(persisted.acknowledged, ["completed:old-run"]);
  const entries = await NodeFSP.readdir(dir);
  NodeAssert.deepEqual(entries, ["config.json.state"]);
});

test("fresh createCheckpointStore rejects if state file already exists before first link", async () => {
  const dir = await makeTempDir();
  const statePath = NodePath.join(dir, "config.json.state");
  await NodeFSP.writeFile(statePath, JSON.stringify({ sentinel: true }));
  const store = createCheckpointStore(
    statePath,
    { initializedAt: now, acknowledged: [], environmentId: "env-1" },
    true,
  );
  await NodeAssert.rejects(
    () =>
      store.save({ initializedAt: now, acknowledged: ["completed:r1"], environmentId: "env-1" }),
    (error) => error instanceof WatcherError && error.code === "checkpoint_write",
  );
  NodeAssert.equal(store.isFresh, true);
  NodeAssert.deepEqual(JSON.parse(await NodeFSP.readFile(statePath, "utf8")), { sentinel: true });
});

test("readAuthResponse parses JSON and cancels unread response bodies on auth and HTTP errors", async () => {
  const cancelled = [];
  const makeErrorResponse = (status, label) => ({
    ok: false,
    status,
    body: {
      cancel: async () => {
        cancelled.push(label);
      },
    },
    json: async () => {
      throw new Error("should not parse error body");
    },
  });

  const ok = await readAuthResponse(
    validConfig,
    "/api/auth/session",
    "GET",
    "session",
    async (url, options) => {
      NodeAssert.equal(url.toString(), "http://127.0.0.1:3773/api/auth/session");
      NodeAssert.equal(options.method, "GET");
      NodeAssert.equal(options.headers.authorization, "Bearer read-only-token");
      return new Response(JSON.stringify({ authenticated: true }), { status: 200 });
    },
  );
  NodeAssert.deepEqual(ok, { authenticated: true });

  await NodeAssert.rejects(
    () =>
      readAuthResponse(validConfig, "/api/auth/session", "GET", "session", async () =>
        makeErrorResponse(401, "401"),
      ),
    (error) => error instanceof WatcherError && error.code === "session_auth",
  );
  await NodeAssert.rejects(
    () =>
      readAuthResponse(validConfig, "/api/auth/websocket-ticket", "POST", "ticket", async () =>
        makeErrorResponse(403, "403"),
      ),
    (error) => error instanceof WatcherError && error.code === "ticket_auth",
  );
  await NodeAssert.rejects(
    () =>
      readAuthResponse(validConfig, "/api/auth/session", "GET", "session", async () =>
        makeErrorResponse(503, "503"),
      ),
    (error) => error instanceof WatcherError && error.code === "session_http",
  );
  NodeAssert.deepEqual(cancelled, ["401", "403", "503"]);

  await NodeAssert.rejects(
    () =>
      readAuthResponse(validConfig, "/api/auth/session", "GET", "session", async () => {
        throw new Error("ECONNREFUSED");
      }),
    (error) => error instanceof WatcherError && error.code === "session_connection",
  );
  await NodeAssert.rejects(
    () =>
      readAuthResponse(
        validConfig,
        "/api/auth/session",
        "GET",
        "session",
        async () => new Response("not-json", { status: 200 }),
      ),
    (error) => error instanceof WatcherError && error.code === "session_payload",
  );
});

test("runWatcherStep resets cursor on snapshot_required and always pauses requests", async () => {
  const paused = [];
  const errors = [];
  const publisher = { setRequestsPaused: (value) => paused.push(value) };
  const logger = { log: () => {}, error: (message) => errors.push(message) };
  const state = { sequence: 42 };

  const transient = await runWatcherStep({
    connect: async () => {
      throw new WatcherError("session_connection");
    },
    state,
    publisher,
    logger,
  });
  NodeAssert.deepEqual(transient, { ok: false, reason: "session_connection" });
  NodeAssert.equal(state.sequence, 42);

  const reset = await runWatcherStep({
    connect: async () => {
      throw new WatcherError("snapshot_required");
    },
    state,
    publisher,
    logger,
  });
  NodeAssert.deepEqual(reset, { ok: false, reason: "snapshot_required" });
  NodeAssert.equal(state.sequence, undefined);

  const ended = await runWatcherStep({
    connect: async () => {},
    state,
    publisher,
    logger,
  });
  NodeAssert.deepEqual(ended, { ok: true });
  NodeAssert.deepEqual(paused, [true, true, true]);
  NodeAssert.equal(errors.length, 3);
});

test("runWatcherStep tells the state the stream is gone", async () => {
  let disconnected = 0;
  const state = { disconnected: () => (disconnected += 1) };
  const publisher = { setRequestsPaused: () => {} };
  const logger = { log: () => {}, error: () => {} };
  await runWatcherStep({ connect: async () => {}, state, publisher, logger });
  await runWatcherStep({
    connect: async () => {
      throw new WatcherError("session_connection");
    },
    state,
    publisher,
    logger,
  });
  NodeAssert.equal(disconnected, 2);
});

test("runWatcherLoop reconnects with backoff until aborted", async () => {
  const controller = new AbortController();
  const sleeps = [];
  const sequences = [];
  const state = { sequence: 7 };
  const publisher = { setRequestsPaused: () => {} };
  const logger = { log: () => {}, error: () => {} };

  await runWatcherLoop({
    connect: async () => {
      sequences.push(state.sequence);
      if (sequences.length === 1) throw new WatcherError("snapshot_required");
      controller.abort();
    },
    state,
    publisher,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    signal: controller.signal,
    logger,
  });

  NodeAssert.deepEqual(sequences, [7, undefined]);
  NodeAssert.deepEqual(sleeps, [5000]);
});

test("runWatcherLoop backs off exponentially from RECONNECT_BASE_MS up to RECONNECT_MAX_MS", async () => {
  const controller = new AbortController();
  const sleeps = [];
  const state = new WatchState("env-1", () => {});
  const publisher = { setRequestsPaused: () => {} };
  const logger = { log: () => {}, error: () => {} };

  await runWatcherLoop({
    connect: async () => {
      throw new WatcherError("session_connection");
    },
    state,
    publisher,
    sleep: async (ms) => {
      sleeps.push(ms);
      if (sleeps.length === 8) controller.abort();
    },
    signal: controller.signal,
    logger,
  });

  NodeAssert.equal(RECONNECT_BASE_MS, 5000);
  NodeAssert.equal(RECONNECT_MAX_MS, 300000);
  NodeAssert.deepEqual(sleeps, [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]);
});

test("runWatcherLoop resets backoff and failure streak after a step that synchronizes", async () => {
  const controller = new AbortController();
  const sleeps = [];
  const logs = [];
  const errors = [];
  let clock = now;
  let attempts = 0;
  const state = new WatchState("env-1", () => {});
  const publisher = { setRequestsPaused: () => {} };
  const logger = {
    log: (message) => logs.push(message),
    error: (message) => errors.push(message),
  };

  await runWatcherLoop({
    connect: async () => {
      attempts += 1;
      if (attempts <= 3) throw new WatcherError("session_connection");
      if (attempts === 4) {
        state.synchronizations += 1;
        throw new WatcherError("stream_failed");
      }
      if (attempts === 5) throw new WatcherError("stream_failed");
      if (attempts === 6) {
        state.synchronizations += 1;
        return;
      }
      state.synchronizations += 1;
    },
    state,
    publisher,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
      if (sleeps.length === 7) controller.abort();
    },
    signal: controller.signal,
    logger,
    now: () => clock,
  });

  NodeAssert.deepEqual(sleeps, [5000, 10000, 20000, 5000, 5000, 5000, 5000]);
  NodeAssert.deepEqual(logs, [
    "Notification watcher reconnected after 3 failed attempts (35s)",
    "Notification watcher reconnected after 1 failed attempts (5s)",
  ]);
  NodeAssert.deepEqual(errors, [
    "Notification connection failed (session_connection); reconnecting",
    "Notification connection failed (stream_failed); reconnecting",
    "Notification connection failed (stream_failed); reconnecting",
    "Notification stream ended; reconnecting",
    "Notification stream ended; reconnecting",
  ]);
});

test("createFailureLog deduplicates repeated reasons, repeats after interval, logs reason changes, and logs recovery", () => {
  const logs = [];
  const errors = [];
  let clock = now;
  const failureLog = createFailureLog({
    logger: {
      log: (message) => logs.push(message),
      error: (message) => errors.push(message),
    },
    now: () => clock,
    repeatAfterMs: 3_600_000,
  });

  failureLog.recovered();
  NodeAssert.deepEqual(logs, []);

  failureLog.failed("session_connection");
  clock += 5_000;
  failureLog.failed("session_connection");
  clock += 3_594_999;
  failureLog.failed("session_connection");
  NodeAssert.deepEqual(errors, [
    "Notification connection failed (session_connection); reconnecting",
  ]);

  clock += 1;
  failureLog.failed("session_connection");
  NodeAssert.deepEqual(errors, [
    "Notification connection failed (session_connection); reconnecting",
    "Notification connection failed (session_connection); reconnecting",
  ]);

  clock += 1_000;
  failureLog.failed("session_auth");
  NodeAssert.deepEqual(errors, [
    "Notification connection failed (session_connection); reconnecting",
    "Notification connection failed (session_connection); reconnecting",
    "Notification connection failed (session_auth); reconnecting",
  ]);

  clock += 3_899_000;
  failureLog.recovered();
  NodeAssert.deepEqual(logs, ["Notification watcher reconnected after 5 failed attempts (2h 5m)"]);

  failureLog.recovered();
  NodeAssert.equal(logs.length, 1);

  clock += 1_000;
  failureLog.failed("session_auth");
  clock += 200_000;
  failureLog.recovered();
  NodeAssert.deepEqual(logs, [
    "Notification watcher reconnected after 5 failed attempts (2h 5m)",
    "Notification watcher reconnected after 1 failed attempts (3m 20s)",
  ]);
  NodeAssert.equal(errors.length, 4);

  failureLog.failed("stream_ended");
  clock += 45_000;
  failureLog.recovered();
  NodeAssert.deepEqual(logs, [
    "Notification watcher reconnected after 5 failed attempts (2h 5m)",
    "Notification watcher reconnected after 1 failed attempts (3m 20s)",
    "Notification watcher reconnected after 1 failed attempts (45s)",
  ]);
  NodeAssert.equal(errors[4], "Notification stream ended; reconnecting");
});

test("createTimestampedLogger prefixes ISO timestamps to log and error messages", () => {
  const logged = [];
  const errored = [];
  let clock = Date.parse("2026-04-19T12:34:56.789Z");
  const logger = createTimestampedLogger(
    {
      log: (...args) => logged.push(args),
      error: (...args) => errored.push(args),
    },
    () => clock,
  );

  logger.log("Notification watcher synchronized");
  clock += 1_000;
  logger.error("Cannot read valid watcher configuration");

  NodeAssert.deepEqual(logged, [["2026-04-19T12:34:56.789Z Notification watcher synchronized"]]);
  NodeAssert.deepEqual(errored, [
    ["2026-04-19T12:34:57.789Z Cannot read valid watcher configuration"],
  ]);
});

test("finalReplyText takes the run's last non-empty assistant message", () => {
  const messages = [
    { role: "assistant", runId: "r1", text: "Earlier run" },
    { role: "user", runId: "r2", text: "Do it" },
    { role: "assistant", runId: "r2", text: "Working on it" },
    { role: "assistant", runId: "r2", text: "All done." },
    { role: "assistant", runId: "r2", text: "  " },
    { role: "assistant", runId: "r3", text: "Next run" },
  ];
  NodeAssert.equal(finalReplyText({ messages }, "r2"), "All done.");
  NodeAssert.equal(finalReplyText({ messages }, "missing"), null);
  NodeAssert.equal(finalReplyText(undefined, "r2"), null);
});

test("readFinalReply gives up on a stalled lookup and closes its subscription", async () => {
  let closed = false;
  const client = {
    "orchestration.subscribeThread": () =>
      Stream.never.pipe(Stream.ensuring(Effect.sync(() => (closed = true)))),
  };
  NodeAssert.equal(await readFinalReply(client, { threadId: "t", runId: "r" }, 10), null);
  NodeAssert.equal(closed, true);
});

test("resolveDevicesPath, readRegisteredDevices, and pruneRegisteredDevices manage devices.json atomically", async () => {
  NodeAssert.equal(
    resolveDevicesPath({ HOME: "/Users/example" }),
    NodePath.join("/Users/example", ".t3", "halo-push", "devices.json"),
  );
  NodeAssert.equal(
    resolveDevicesPath({ HOME: "/Users/example", T3CODE_HOME: "/tmp/custom-t3" }),
    NodePath.join(NodePath.resolve("/tmp/custom-t3"), "halo-push", "devices.json"),
  );

  const dir = await makeTempDir();
  const devicesPath = NodePath.join(dir, "devices.json");
  NodeAssert.deepEqual(await readRegisteredDevices(devicesPath), []);

  const tokenA = "aa".repeat(32);
  const tokenB = "bb".repeat(32);
  await NodeFSP.writeFile(
    devicesPath,
    JSON.stringify({
      version: 1,
      devices: [
        {
          deviceId: "iphone-1",
          token: tokenA,
          apsEnvironment: "production",
          bundleId: "com.columbuslabs.halo",
          updatedAt: now - 1_000,
        },
        {
          deviceId: "iphone-2",
          token: tokenB,
          apsEnvironment: "sandbox",
          bundleId: "com.columbuslabs.halo.dev",
          updatedAt: now,
        },
      ],
    }),
    { mode: 0o600 },
  );

  NodeAssert.deepEqual(await readRegisteredDevices(devicesPath, NodeFSP, () => now), [
    { token: tokenB, environment: "sandbox", topic: "com.columbuslabs.halo.dev" },
    { token: tokenA, environment: "production", topic: "com.columbuslabs.halo" },
  ]);

  await pruneRegisteredDevices(devicesPath, [tokenB.toUpperCase()]);
  const stat = await NodeFSP.stat(devicesPath);
  NodeAssert.equal(stat.mode & 0o777, 0o600);
  NodeAssert.deepEqual(await readRegisteredDevices(devicesPath, NodeFSP, () => now), [
    { token: tokenA, environment: "production", topic: "com.columbuslabs.halo" },
  ]);
  NodeAssert.deepEqual(await NodeFSP.readdir(dir), ["devices.json"]);
});

test("handleShellItem invokes optional onSynchronized after unpausing publisher", async () => {
  const dir = await makeTempDir();
  const statePath = NodePath.join(dir, "config.json.state");
  const store = createCheckpointStore(
    statePath,
    { initializedAt: now, acknowledged: [], environmentId: "env-1" },
    true,
  );
  const state = new WatchState("env-1", () => {});
  const publisher = {
    requestsPaused: true,
    setRequestsPaused(paused) {
      this.requestsPaused = paused;
    },
  };
  const logger = { log: () => {}, error: () => {} };
  const activeAtCallback = [];

  state.begin();
  await handleShellItem(
    state,
    { kind: "snapshot", snapshot: { snapshotSequence: 1, threads: [], archivedThreads: [] } },
    store,
    publisher,
    logger,
    undefined,
    () => activeAtCallback.push(!publisher.requestsPaused),
  );
  NodeAssert.deepEqual(activeAtCallback, []);

  await handleShellItem(state, { kind: "synchronized" }, store, publisher, logger, undefined, () =>
    activeAtCallback.push(!publisher.requestsPaused),
  );
  NodeAssert.deepEqual(activeAtCallback, [true]);
});
