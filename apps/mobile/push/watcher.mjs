#!/usr/bin/env node
import { openWatcherSession } from "./watcherAuth.halo.mjs";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import {
  Publisher,
  WatchState,
  WatcherError,
  DESCRIBE_TIMEOUT_MS,
  createHeartbeat,
  selectPushDevices,
  validateConfig,
  acceptShellItem,
  hasReadOnlyScope,
} from "./watcher-core.mjs";
import { isMonitoringHalo } from "./macPresence.halo.mjs";

const validEventIds = (ids) =>
  Array.isArray(ids) && ids.every((id) => typeof id === "string" && id.length <= 512);

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SETTINGS_TIMEOUT_MS = 3000;

export const RECONNECT_BASE_MS = 5000;
export const RECONNECT_MAX_MS = 300000;

export function createTimestampedLogger(base = console, now = Date.now) {
  const prefix = () => `${new Date(now()).toISOString()} `;
  return {
    log: (message, ...args) => base.log(`${prefix()}${message}`, ...args),
    error: (message, ...args) => base.error(`${prefix()}${message}`, ...args),
  };
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function formatFailureMessage(reason) {
  return reason === "stream_ended"
    ? "Notification stream ended; reconnecting"
    : `Notification connection failed (${reason}); reconnecting`;
}

export function createFailureLog({
  logger = console,
  now = Date.now,
  repeatAfterMs = 3_600_000,
} = {}) {
  let failures = 0;
  let startedAt = null;
  let lastReason = null;
  let lastLoggedAt = null;

  return {
    failed(reason) {
      const at = now();
      if (failures === 0) startedAt = at;
      failures += 1;
      if (reason !== lastReason || lastLoggedAt === null || at - lastLoggedAt >= repeatAfterMs) {
        logger.error(formatFailureMessage(reason));
        lastReason = reason;
        lastLoggedAt = at;
      }
    },
    recovered() {
      if (failures > 0) {
        const elapsed = startedAt === null ? 0 : now() - startedAt;
        logger.log(
          `Notification watcher reconnected after ${failures} failed attempts (${formatDuration(elapsed)})`,
        );
      }
      failures = 0;
      startedAt = null;
      lastReason = null;
      lastLoggedAt = null;
    },
  };
}

export async function loadWatcherConfig(configPath, fs = NodeFSP) {
  if (!configPath) throw new Error("HALO_PUSH_CONFIG is required");
  return validateConfig(JSON.parse(await fs.readFile(configPath, "utf8")));
}

export function resolveDevicesPath(env = process.env) {
  const userHome = env.HOME?.trim() || NodeOS.homedir();
  const customHome = env.T3CODE_HOME?.trim();
  const home = customHome ? NodePath.resolve(customHome) : NodePath.join(userHome, ".t3");
  return NodePath.join(home, "halo-push", "devices.json");
}

export async function readRegisteredDevices(devicesPath, fs = NodeFSP, now = Date.now) {
  try {
    const parsed = JSON.parse(await fs.readFile(devicesPath, "utf8"));
    return selectPushDevices(parsed, now());
  } catch {
    return [];
  }
}

export async function pruneRegisteredDevices(devicesPath, tokens, fs = NodeFSP) {
  const drop = new Set(
    (Array.isArray(tokens) ? tokens : [])
      .filter((token) => typeof token === "string" && token.length > 0)
      .map((token) => token.toLowerCase()),
  );
  if (drop.size === 0) return;
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(devicesPath, "utf8"));
  } catch {
    return;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.devices)
  ) {
    return;
  }
  const remaining = parsed.devices.filter(
    (entry) => typeof entry?.token !== "string" || !drop.has(entry.token.toLowerCase()),
  );
  if (remaining.length === parsed.devices.length) return;
  const temporary = `${devicesPath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(
      temporary,
      `${JSON.stringify({ ...parsed, devices: remaining }, null, 2)}\n`,
      { mode: 0o600, flag: "wx" },
    );
    await fs.rename(temporary, devicesPath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

// The checkpoint holds only timestamps and opaque event IDs, never credentials or content.
export async function loadCheckpoint(statePath, environmentId, fs = NodeFSP, now = Date.now) {
  try {
    const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
    if (
      saved.environmentId !== environmentId ||
      !Number.isFinite(saved.initializedAt) ||
      !validEventIds(saved.acknowledged)
    )
      throw new Error("Invalid checkpoint");
    return {
      checkpoint: {
        initializedAt: saved.initializedAt,
        acknowledged: saved.acknowledged.slice(-4096),
        environmentId,
      },
      isFresh: false,
    };
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return {
      checkpoint: { initializedAt: now(), acknowledged: [], environmentId },
      isFresh: true,
    };
  }
}

export function createCheckpointStore(statePath, initialCheckpoint, isFresh = false, fs = NodeFSP) {
  let checkpoint = initialCheckpoint;
  let needsCreate = isFresh;
  return {
    get current() {
      return checkpoint;
    },
    get isFresh() {
      return needsCreate;
    },
    async save(next) {
      const temporary = `${statePath}.${NodeCrypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        if (needsCreate) {
          await fs.link(temporary, statePath);
          needsCreate = false;
        } else {
          await fs.rename(temporary, statePath);
        }
        checkpoint = next;
      } catch {
        throw new WatcherError("checkpoint_write");
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
    },
  };
}

export async function readAuthResponse(config, path, method, stage, fetchImpl = fetch) {
  let response;
  try {
    const url = new URL(path, config.origin);
    response = await fetchImpl(url, {
      redirect: "error",
      method,
      headers: config.proof
        ? {
            authorization: `DPoP ${config.t3Token}`,
            dpop: await config.proof(method, url.href, config.t3Token),
          }
        : { authorization: `Bearer ${config.t3Token}` },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new WatcherError(`${stage}_connection`);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel?.().catch(() => {});
    throw new WatcherError(`${stage}_auth`);
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new WatcherError(`${stage}_http`);
  }
  try {
    return await response.json();
  } catch {
    throw new WatcherError(`${stage}_payload`);
  }
}

/** The last assistant message of a run, from a thread snapshot's messages. */
export function finalReplyText(projection, runId) {
  const messages = projection?.messages;
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message?.role === "assistant" &&
      message.runId === runId &&
      typeof message.text === "string" &&
      message.text.trim()
    )
      return message.text;
  }
  return null;
}

/** Reads one bounded thread snapshot and closes the subscription, at the latest when the lookup times out. */
export function readFinalReply(client, { threadId, runId }, timeoutMs = DESCRIBE_TIMEOUT_MS) {
  return Effect.runPromise(
    client["orchestration.subscribeThread"]({ threadId, acceptBoundedSnapshot: true }).pipe(
      Stream.filter((item) => item.kind === "snapshot"),
      Stream.runHead,
      Effect.timeoutOption(timeoutMs),
      Effect.map((item) =>
        Option.isSome(item) && Option.isSome(item.value)
          ? finalReplyText(item.value.value.projection, runId)
          : null,
      ),
    ),
  );
}

export function watchNotificationSettings(client, { setAutomation, setOnlyWhenDone }, ready) {
  return client
    .subscribeServerConfig({
      omitKeybindings: true,
      workspaceSnapshotsOnDemand: true,
      providerCatalogsOnDemand: true,
    })
    .pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const settings =
            event.type === "snapshot"
              ? event.config.settings
              : event.type === "settingsUpdated"
                ? event.payload.settings
                : undefined;
          if (settings === undefined) return;
          setAutomation(settings.haloAutomationNotifications === true);
          setOnlyWhenDone(settings.haloNotifyOnlyWhenDone !== false);
          yield* Deferred.succeed(ready, undefined);
        }),
      ),
      Effect.ignore,
      Effect.ensuring(
        Effect.sync(() => setAutomation(false)).pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
        ),
      ),
    );
}

export async function handleShellItem(
  state,
  item,
  checkpointStore,
  publisher,
  logger = console,
  failureLog,
  onSynchronized,
) {
  await acceptShellItem(state, item, (acknowledged) =>
    checkpointStore.save({ ...checkpointStore.current, acknowledged }),
  );
  if (item.kind === "synchronized") {
    state.synchronizations += 1;
    publisher.setRequestsPaused(false);
    logger.log("Notification watcher synchronized");
    failureLog?.recovered();
    onSynchronized?.();
  }
}

export async function runWatcherStep({
  connect,
  state,
  publisher,
  logger = console,
  failureLog = createFailureLog({ logger }),
}) {
  const before = state?.synchronizations ?? 0;
  const recordFailure = (reason) => {
    if ((state?.synchronizations ?? 0) > before) {
      failureLog.recovered();
      logger.error(formatFailureMessage(reason));
    } else {
      failureLog.failed(reason);
    }
  };
  try {
    await connect();
    recordFailure("stream_ended");
    return { ok: true };
  } catch (error) {
    const reason = error instanceof WatcherError ? error.code : "stream_failed";
    if (reason === "snapshot_required") state.sequence = undefined;
    recordFailure(reason);
    return { ok: false, reason };
  } finally {
    publisher.setRequestsPaused(true);
    state?.disconnected?.();
  }
}

export async function runWatcherLoop({
  connect,
  state,
  publisher,
  sleep = defaultSleep,
  signal,
  logger = console,
  now = Date.now,
  failureLog = createFailureLog({ logger, now }),
}) {
  let consecutiveFailures = 0;
  for (;;) {
    if (signal?.aborted) break;
    const before = state?.synchronizations ?? 0;
    await runWatcherStep({ connect, state, publisher, logger, failureLog });
    if (signal?.aborted) break;
    let delay;
    if ((state?.synchronizations ?? 0) > before) {
      failureLog.recovered();
      consecutiveFailures = 0;
      delay = RECONNECT_BASE_MS;
    } else {
      consecutiveFailures += 1;
      delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (consecutiveFailures - 1));
    }
    await sleep(delay);
  }
}

export async function main() {
  const logger = createTimestampedLogger();
  let config;
  try {
    config = await loadWatcherConfig(process.env.HALO_PUSH_CONFIG);
  } catch {
    logger.error("Cannot read valid watcher configuration");
    process.exit(1);
  }
  const statePath = `${process.env.HALO_PUSH_CONFIG}.state`;
  let loaded;
  try {
    loaded = await loadCheckpoint(statePath, config.environmentId);
  } catch {
    logger.error("Cannot read watcher checkpoint");
    process.exit(1);
  }
  const checkpointStore = createCheckpointStore(statePath, loaded.checkpoint, loaded.isFresh);
  const failureLog = createFailureLog({ logger });
  const devicesPath = resolveDevicesPath();
  const readDevices = () => readRegisteredDevices(devicesPath);
  const pruneDevices = (tokens) => pruneRegisteredDevices(devicesPath, tokens);
  let liveClient;
  const describe = (reply) => (liveClient ? readFinalReply(liveClient, reply) : null);
  const publisher = new Publisher(
    config,
    fetch,
    async (id) => {
      try {
        const acknowledged = [...checkpointStore.current.acknowledged, id].slice(-4096);
        await checkpointStore.save({ ...checkpointStore.current, acknowledged });
      } catch {
        logger.error("Cannot save notification acknowledgement (checkpoint_write)");
      }
    },
    describe,
    {
      readDevices,
      pruneDevices,
      isMonitoringHalo:
        Effect.runSync(HostProcess.Platform) === "darwin" ? isMonitoringHalo : undefined,
    },
  );
  publisher.setRequestsPaused(true);
  const heartbeat = createHeartbeat({
    config,
    readDevices,
    pruneDevices,
    isActive: () => !publisher.requestsPaused,
    logger,
  });
  const offlineAlertsEnabled = config.offlineAlerts !== false;
  if (offlineAlertsEnabled) {
    heartbeat.start();
  } else {
    await heartbeat.sendStopping();
  }
  let stopping = false;
  const handleShutdown = () => {
    if (stopping) return;
    stopping = true;
    heartbeat.stop();
    void heartbeat.sendStopping(3000).finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGTERM", handleShutdown);
  process.once("SIGINT", handleShutdown);
  const state = new WatchState(
    config.environmentId,
    (event) => publisher.enqueue(event),
    loaded.isFresh ? null : checkpointStore.current,
    (id) => publisher.cancel(id),
  );
  // Stay quiet about unfinished work until the server's setting has loaded.
  state.setOnlyWhenDone(true);

  async function connect() {
    const auth = await openWatcherSession(config, process.env.HALO_PUSH_CONFIG);
    const session = await readAuthResponse(auth, "/api/auth/session", "GET", "session");
    if (session?.authenticated !== true) throw new WatcherError("session_auth");
    if (!hasReadOnlyScope(session)) throw new WatcherError("session_scope");
    const response = await readAuthResponse(auth, "/api/auth/websocket-ticket", "POST", "ticket");
    const ticket = response?.ticket;
    if (typeof ticket !== "string" || !ticket) throw new WatcherError("ticket_payload");
    const url = new URL("/ws", config.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("orchestrationProtocol", ORCHESTRATION_PROTOCOL_VERSION);
    url.searchParams.set("wsTicket", ticket);
    if (auth.proof)
      url.searchParams.set(
        "dpop",
        await auth.proof("GET", new URL("/ws", config.origin).href, ticket),
      );
    state.begin();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const protocol = yield* Layer.build(
          RpcClient.layerProtocolSocket().pipe(
            Layer.provide(Socket.layerWebSocket(url.toString())),
            Layer.provide(RpcSerialization.layerJson),
            Layer.provide(Socket.layerWebSocketConstructorGlobal),
          ),
        );
        const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
        liveClient = client;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (liveClient === client) liveClient = undefined;
          }),
        );
        const settingsReady = yield* Deferred.make();
        yield* watchNotificationSettings(
          client,
          {
            setAutomation: (enabled) => publisher.setAutomationNotifications(enabled),
            setOnlyWhenDone: (enabled) => state.setOnlyWhenDone(enabled),
          },
          settingsReady,
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        const options = {
          requestCompletionMarker: true,
          ...(state.sequence === undefined ? {} : { afterSequence: state.sequence }),
        };
        yield* client["orchestration.subscribeShell"](options).pipe(
          Stream.runForEach((item) =>
            Effect.gen(function* () {
              if (item.kind === "synchronized") {
                yield* Deferred.await(settingsReady).pipe(
                  Effect.timeoutOption(SETTINGS_TIMEOUT_MS),
                );
              }
              yield* Effect.tryPromise({
                try: () =>
                  handleShellItem(
                    state,
                    item,
                    checkpointStore,
                    publisher,
                    logger,
                    failureLog,
                    offlineAlertsEnabled ? () => void heartbeat.beat() : undefined,
                  ),
                catch: (error) => error,
              });
            }),
          ),
        );
      }),
    );
    const result = await Effect.runPromiseExit(
      auth.keepAlive ? Effect.raceFirst(program, auth.keepAlive) : program,
    );
    if (Exit.isFailure(result)) {
      throw Option.getOrUndefined(Cause.findErrorOption(result.cause));
    }
  }

  await runWatcherLoop({ connect, state, publisher, logger, failureLog });
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url;

if (isDirectEntry) {
  await main();
}
