import * as DateTime from "effect/DateTime";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  CompletionGate,
  isThreadUnfinished,
  requestAlertKind,
  userWaitRequest,
} from "./completionGate.halo.mjs";

const MAX_SEEN = 4096;
const MAX_CATCHUP_THREADS = 5000;
const MAX_PENDING_SENDS = 500;
const EVENT_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 25_000;
const DEVICE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PUSH_DEVICES = 10;
const MAX_RESPONSE_BYTES = 16 * 1024;
const DEVICE_TOKEN_PATTERN = /^[0-9a-fA-F]{64,200}$/;
const DEVICE_TOPIC_PATTERN = /^com\.columbuslabs\.halo(\.preview|\.dev)?$/;
const actionable = (event) => event.kind === "approval" || event.kind === "input";
const fresh = (at) => at != null && at + EVENT_TTL_MS > Date.now();
const runAlertKind = (thread, onlyWhenDone) => {
  const root =
    thread.lineage.relationshipToParent !== "subagent" &&
    !thread.lineage.sideChat &&
    !thread.lineage.workflowStep;
  return root &&
    ["completed", "failed"].includes(thread.status) &&
    !thread.workflowRun &&
    (onlyWhenDone === true || !thread.latestRunBackgroundWake) &&
    !thread.latestRunStopRequested
    ? thread.status
    : null;
};
const isAutomationRun = (thread) =>
  (thread.latestRunAutomation ?? thread.automationThread ?? thread.latestRunQuiet) === true;
export const TITLE_LIMIT = 80;
export const PREVIEW_LIMIT = 160;
export const DESCRIBE_TIMEOUT_MS = 3000;
const PLACEHOLDER_TITLE = "New thread";

/** Markdown to one plain line, cut at a word near `limit` characters. */
export function notificationText(text, limit) {
  if (typeof text !== "string") return null;
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]+/gm, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  const chars = Array.from(plain);
  if (chars.length <= limit) return plain;
  const cut = chars.slice(0, limit - 1).join("");
  const word = cut.lastIndexOf(" ");
  return `${(word > cut.length * 0.6 ? cut.slice(0, word) : cut).trimEnd()}…`;
}

export class WatcherError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const timestamp = (value) => {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Date.parse(value);
    return Number.isFinite(n) ? n : null;
  }
  try {
    const n = DateTime.toEpochMillis(value);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
};

export class WatchState {
  constructor(environmentId, emit, checkpoint = null, cancel = () => {}) {
    this.environmentId = environmentId;
    this.emit = emit;
    this.cancel = cancel;
    this.pending = new Map();
    this.sequence = undefined;
    this.pendingSequence = undefined;
    this.startedAt = checkpoint
      ? Math.max(checkpoint.initializedAt, Date.now() - 24 * 60 * 60 * 1000)
      : Date.now();
    this.snapshotReplay = false;
    this.initialized = !!checkpoint;
    this.syncing = true;
    this.catchupRuns = new Map();
    this.removedThreads = new Set();
    this.baselined = !!checkpoint;
    this.catchup = new Map();
    this.seen = new Set(checkpoint?.acknowledged?.slice(-MAX_SEEN) ?? []);
    this.projectTitles = new Map();
    this.threadOrigins = new Map();
    this.synchronizations = 0;
    this.onlyWhenDone = false;
    this.completions = new CompletionGate((thread) =>
      this.event(thread, thread.latestRunId, "completed", Date.now()),
    );
  }
  setOnlyWhenDone(enabled) {
    if (this.onlyWhenDone === enabled) return;
    this.onlyWhenDone = enabled;
    if (!enabled) this.completions.clear();
  }
  disconnected() {
    this.completions.pause();
  }
  threadTitle(thread) {
    const title = typeof thread.title === "string" ? thread.title.trim() : "";
    if (title && title !== PLACEHOLDER_TITLE) return notificationText(title, TITLE_LIMIT);
    return notificationText(this.projectTitles.get(thread.projectId), TITLE_LIMIT);
  }
  begin() {
    this.completions.pause();
    if (!this.initialized) {
      this.completions.clear();
      this.baselined = false;
      this.pending.clear();
      this.seen.clear();
    }
    this.syncing = true;
    this.pendingSequence = this.sequence;
    this.snapshotReplay = false;
    this.catchup.clear();
    this.catchupRuns.clear();
    this.removedThreads.clear();
  }
  remember(id) {
    this.seen.add(id);
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.values().next().value);
  }
  event(thread, candidate, kind, at, extra = null) {
    if (!candidate || !fresh(at)) return;
    const eventId = `${kind}:${candidate}`;
    if (this.seen.has(eventId)) return;
    const receiptThreadId =
      thread.lineage.relationshipToParent === "subagent" ? thread.lineage.rootThreadId : thread.id;
    const automation = isAutomationRun(thread) || this.hasAutomationParent(thread);
    const title = this.threadTitle(thread);
    const detail = kind === "failed" ? notificationText(thread.lastError, PREVIEW_LIMIT) : null;
    const admitted = this.emit({
      environmentId: this.environmentId,
      threadId: receiptThreadId,
      ...(receiptThreadId === thread.id ? {} : { targetThreadId: thread.id }),
      eventId,
      kind,
      occurredAt: at,
      ...extra,
      ...(automation ? { automation } : {}),
      ...(title ? { title } : {}),
      ...(detail ? { preview: detail } : {}),
      ...(kind === "completed" ? { reply: { threadId: thread.id, runId: candidate } } : {}),
    });
    if (admitted !== false) this.remember(eventId);
  }
  process(thread, baseline = false, runOnly = false) {
    if (!thread?.id || !thread.lineage?.rootThreadId) return;
    const runAt = timestamp(thread.latestRunCompletedAt);
    const runKind = runAlertKind(thread, this.onlyWhenDone);
    const pendingRequest = thread.pendingRuntimeRequest;
    // An ignored request kind must not hide a wait the user has to end.
    const req =
      this.onlyWhenDone && !runOnly && !requestAlertKind(pendingRequest)
        ? (userWaitRequest(thread) ?? pendingRequest)
        : pendingRequest;
    const reqKind = requestAlertKind(req);
    const requestId = reqKind && req.id ? `${reqKind}:${req.id}` : null;
    const previous = !runOnly && this.pending.get(thread.id);
    if (previous && previous !== requestId) this.cancelRequest(previous);
    if (!runOnly && requestId) {
      if (!this.pending.has(thread.id) && this.pending.size >= MAX_CATCHUP_THREADS)
        throw new WatcherError("pending_capacity");
      this.pending.set(thread.id, requestId);
    } else if (!runOnly) this.pending.delete(thread.id);
    const reqAt = timestamp(req?.createdAt);
    if (baseline) {
      if (runKind && thread.latestRunId && fresh(runAt))
        this.remember(`${runKind}:${thread.latestRunId}`);
      if (reqKind && req.id && fresh(reqAt)) this.remember(`${reqKind}:${req.id}`);
    } else {
      if (this.onlyWhenDone) this.processDoneRun(thread, runKind, runAt, runOnly);
      else if (runKind && (!this.snapshotReplay || runAt >= this.startedAt))
        this.event(thread, thread.latestRunId, runKind, runAt);
      if (reqKind && (!this.snapshotReplay || reqAt >= this.startedAt))
        this.event(
          thread,
          req.id,
          reqKind,
          reqAt,
          reqKind === "approval" ? { requestKind: req.kind } : null,
        );
    }
  }
  /** Failures alert at once; a finished run waits in the gate until the thread's work is done. */
  processDoneRun(thread, runKind, runAt, runOnly) {
    if (runKind === "failed" && (!this.snapshotReplay || runAt >= this.startedAt))
      this.event(thread, thread.latestRunId, runKind, runAt);
    // A superseded catch-up row says nothing about the thread now; its final row decides.
    if (runOnly) return;
    const runId = thread.latestRunId;
    const eligible =
      runKind === "completed" &&
      Boolean(runId) &&
      runAt !== null &&
      !this.seen.has(`completed:${runId}`) &&
      (this.completions.has(thread.id, runId) ||
        (runAt >= this.startedAt && (fresh(runAt) || isThreadUnfinished(thread))));
    if (eligible) this.completions.hold(thread);
    else this.completions.drop(thread.id);
  }
  item(item) {
    if (item.kind === "snapshot") {
      if (item.resolvedRepositoryIdentityRoots !== undefined) return;
      this.catchup.clear();
      this.catchupRuns.clear();
      this.removedThreads.clear();
      this.pendingSequence = item.snapshot.snapshotSequence;
      this.snapshotReplay = this.initialized;
      this.projectTitles.clear();
      for (const project of item.snapshot.projects ?? []) this.rememberProject(project);
      this.threadOrigins.clear();
      for (const row of item.snapshot.threads) this.rememberThreadOrigin(row);
      if (this.initialized)
        this.completions.retain(new Set(item.snapshot.threads.map((row) => row.id)));
      const baseline = !this.initialized && !this.baselined;
      for (const row of item.snapshot.threads) {
        if (baseline) this.process(row, true);
        else this.buffer(row, true);
      }
      if (baseline) this.baselined = true;
      return;
    }
    if (item.kind === "synchronized") {
      if (this.baselined) {
        for (const threadId of this.pending.keys()) {
          if (
            this.removedThreads.has(threadId) ||
            (this.snapshotReplay && !this.catchup.has(threadId))
          )
            this.removePending(threadId);
        }
        for (const row of this.catchupRuns.values())
          this.process({ ...row, pendingRuntimeRequest: null }, false, true);
        for (const row of this.catchup.values()) this.process(row);
      }
      this.catchup.clear();
      this.catchupRuns.clear();
      this.removedThreads.clear();
      this.sequence = this.pendingSequence;
      this.initialized = true;
      this.syncing = false;
      this.snapshotReplay = false;
      this.completions.resume();
      return;
    }
    if (item.kind === "snapshot-required") throw new WatcherError("snapshot_required");
    if (Number.isSafeInteger(item.sequence)) {
      if (this.syncing) this.pendingSequence = item.sequence;
      else this.sequence = item.sequence;
    }
    if (item.kind === "project.updated") return this.rememberProject(item.project);
    if (item.kind === "project.removed") return void this.projectTitles.delete(item.projectId);
    if (item.location === "archive") return;
    if (item.kind === "thread.updated") {
      this.rememberThreadOrigin(item.thread);
      if (this.syncing) this.buffer(item.thread);
      else this.process(item.thread, !this.initialized);
    } else if (item.kind === "thread.removed") {
      this.threadOrigins.delete(item.threadId);
      this.completions.drop(item.threadId);
      if (this.syncing) {
        this.catchup.delete(item.threadId);
        for (const [runId, row] of this.catchupRuns) {
          if (row.id === item.threadId) this.catchupRuns.delete(runId);
        }
        if (this.pending.has(item.threadId)) this.removedThreads.add(item.threadId);
      } else this.removePending(item.threadId);
    }
  }
  rememberProject(project) {
    if (project?.id && typeof project.title === "string")
      this.projectTitles.set(project.id, project.title);
  }
  rememberThreadOrigin(thread) {
    if (!thread?.id || !thread.lineage) return;
    this.threadOrigins.set(thread.id, {
      automation: isAutomationRun(thread),
      parentId:
        thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null,
    });
  }
  hasAutomationParent(thread) {
    if (thread.lineage.relationshipToParent !== "subagent") return false;
    const { parentThreadId, rootThreadId } = thread.lineage;
    const visited = new Set([thread.id]);
    let id = parentThreadId ?? rootThreadId;
    while (id && !visited.has(id)) {
      visited.add(id);
      const parent = this.threadOrigins.get(id);
      if (!parent) return this.threadOrigins.get(rootThreadId)?.automation === true;
      if (parent.automation) return true;
      id = parent.parentId;
    }
    return false;
  }
  removePending(threadId) {
    const pending = this.pending.get(threadId);
    if (pending) this.cancelRequest(pending);
    this.pending.delete(threadId);
  }
  cancelRequest(id) {
    if (this.cancel(id) === true) this.seen.delete(id);
  }
  buffer(row, fromSnapshot = false) {
    if (!row?.id || !row.lineage?.rootThreadId) return;
    // The alert setting can arrive after the snapshot, so keep what either mode needs.
    const runKind = runAlertKind(row, true);
    const runAt = timestamp(row.latestRunCompletedAt);
    const runEligible =
      runKind !== null &&
      Boolean(row.latestRunId) &&
      fresh(runAt) &&
      (!this.snapshotReplay || runAt >= this.startedAt) &&
      !this.seen.has(`${runKind}:${row.latestRunId}`);
    const req = row.pendingRuntimeRequest;
    const reqKind = requestAlertKind(req);
    const hasActionableRequest = Boolean(reqKind && req?.id);
    const mayStillAlert =
      (runKind === "completed" &&
        Boolean(row.latestRunId) &&
        runAt >= this.startedAt &&
        !this.seen.has(`completed:${row.latestRunId}`) &&
        isThreadUnfinished(row)) ||
      backgroundWorkNeedsUserAction(row.pendingBackgroundTasks ?? []) ||
      this.completions.has(row.id);
    if (fromSnapshot && !runEligible && !hasActionableRequest && !mayStillAlert) return;
    this.removedThreads.delete(row.id);
    if (!this.catchup.has(row.id) && this.catchup.size >= MAX_CATCHUP_THREADS)
      throw new WatcherError("catchup_capacity");
    this.catchup.set(row.id, row);
    if (runEligible) {
      if (!this.catchupRuns.has(row.latestRunId) && this.catchupRuns.size >= MAX_CATCHUP_THREADS)
        throw new WatcherError("catchup_capacity");
      this.catchupRuns.set(row.latestRunId, row);
    }
  }
}

function retryAfterMs(response, now) {
  const header = response?.headers?.get("retry-after")?.trim();
  if (!header) return 0;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}

/** The event the Worker accepts: routing fields, plus the alert text unless previews are off. */
export function wireEvent(event, previews) {
  const { automation: _automation, reply: _reply, title, preview, ...wire } = event;
  if (!previews) return wire;
  return { ...wire, ...(title ? { title } : {}), ...(preview ? { preview } : {}) };
}

/** Selects up to 10 fresh, valid Halo APNs device targets, newest first. */
export function selectPushDevices(file, now = Date.now()) {
  if (!file || typeof file !== "object" || Array.isArray(file) || !Array.isArray(file.devices)) {
    return [];
  }
  const cutoff = now - DEVICE_MAX_AGE_MS;
  const candidates = [];
  for (const entry of file.devices) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (
      typeof entry.updatedAt !== "number" ||
      !Number.isFinite(entry.updatedAt) ||
      entry.updatedAt < cutoff
    ) {
      continue;
    }
    if (typeof entry.token !== "string" || !DEVICE_TOKEN_PATTERN.test(entry.token)) continue;
    if (entry.apsEnvironment !== "sandbox" && entry.apsEnvironment !== "production") continue;
    if (typeof entry.bundleId !== "string" || !DEVICE_TOPIC_PATTERN.test(entry.bundleId)) continue;
    candidates.push({
      token: entry.token.toLowerCase(),
      environment: entry.apsEnvironment,
      topic: entry.bundleId,
      updatedAt: entry.updatedAt,
    });
  }
  candidates.sort((left, right) => right.updatedAt - left.updatedAt);
  const selected = [];
  const seenTokens = new Set();
  for (const candidate of candidates) {
    if (seenTokens.has(candidate.token)) continue;
    seenTokens.add(candidate.token);
    selected.push({
      token: candidate.token,
      environment: candidate.environment,
      topic: candidate.topic,
    });
    if (selected.length >= MAX_PUSH_DEVICES) break;
  }
  return selected;
}

async function readInvalidTokens(response) {
  if (response.status !== 200 && response.status !== 422 && response.status !== 503) {
    await response.body?.cancel?.().catch(() => {});
    return [];
  }
  let text = "";
  if (typeof response.body?.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    let exceeded = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          exceeded = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
      }
    } catch {
      await reader.cancel().catch(() => {});
      return [];
    } finally {
      reader.releaseLock();
    }
    if (exceeded || total === 0) return [];
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(merged);
  } else if (typeof response.text === "function") {
    try {
      text = await response.text();
    } catch {
      await response.body?.cancel?.().catch(() => {});
      return [];
    }
    if (!text || text.length > MAX_RESPONSE_BYTES) return [];
  } else {
    await response.body?.cancel?.().catch(() => {});
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed?.invalidTokens)) return [];
    return parsed.invalidTokens.filter((token) => typeof token === "string" && token.length > 0);
  } catch {
    return [];
  }
}

async function withTimeout(start, ms) {
  let timer;
  try {
    return await Promise.race([
      start(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class Publisher {
  /** `describe` reads a run's final reply; a slow or failed read sends the alert without it. */
  constructor(
    config,
    fetchImpl = fetch,
    acknowledge = () => {},
    describe = async () => null,
    { readDevices = () => [], pruneDevices = async () => {}, isMonitoringHalo } = {},
  ) {
    this.config = config;
    this.fetch = fetchImpl;
    this.acknowledge = acknowledge;
    this.describe = describe;
    this.isMonitoringHalo = isMonitoringHalo;
    this.readDevices = readDevices;
    this.pruneDevices = pruneDevices;
    this.previews = config.previews !== false;
    this.queue = new Map();
    this.running = false;
    this.requestsPaused = false;
    this.automationNotifications = false;
  }
  enqueue(event) {
    if (event.automation && !this.automationNotifications) return true;
    if (this.queue.has(event.eventId)) return true;
    this.expire(Date.now());
    if (this.queue.size >= MAX_PENDING_SENDS) {
      console.error("Notification queue is full");
      return false;
    }
    this.queue.set(event.eventId, { event, attempts: 0, nextAttemptAt: 0 });
    void this.drain();
    return true;
  }
  setAutomationNotifications(enabled) {
    if (this.automationNotifications === enabled) return;
    this.automationNotifications = enabled;
    if (enabled) return;
    for (const [id, { event }] of this.queue) {
      if (!event.automation) continue;
      this.queue.delete(id);
      if (this.currentId === id) this.currentAbort?.abort();
    }
    void this.drain();
  }
  setRequestsPaused(paused) {
    if (this.requestsPaused === paused) return;
    this.requestsPaused = paused;
    if (paused && this.currentRequest) this.currentAbort?.abort();
    void this.drain();
  }
  cancel(id) {
    const removed = this.queue.delete(id);
    if (this.currentId === id) this.currentAbort?.abort();
    void this.drain();
    return removed;
  }
  expire(now) {
    for (const [id, { event }] of this.queue) {
      if (event.occurredAt + EVENT_TTL_MS <= now) this.queue.delete(id);
    }
  }
  async drain() {
    if (this.running) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.running = true;
    try {
      while (this.queue.size) {
        const now = Date.now();
        this.expire(now);
        let next;
        let wakeAt = Infinity;
        for (const entry of this.queue.values()) {
          wakeAt = Math.min(wakeAt, entry.event.occurredAt + EVENT_TTL_MS);
          if (this.requestsPaused && actionable(entry.event)) continue;
          if (entry.nextAttemptAt <= now) {
            if (entry.attempts === 0) {
              next = entry;
              break;
            }
            next ??= entry;
          } else {
            wakeAt = Math.min(wakeAt, entry.nextAttemptAt);
          }
        }
        if (!next) {
          if (Number.isFinite(wakeAt)) {
            this.timer = setTimeout(() => void this.drain(), Math.max(0, wakeAt - now));
          }
          return;
        }
        await this.publish(next);
      }
    } finally {
      this.running = false;
    }
  }
  async publish(entry) {
    const { event } = entry;
    const id = event.eventId;
    if (event.kind === "completed" && this.isMonitoringHalo) {
      const watching = await this.isMonitoringHalo();
      if (this.queue.get(id) !== entry) return;
      if (watching) {
        this.queue.delete(id);
        await this.acknowledge(id);
        return;
      }
    }
    if (this.previews && event.reply && !event.preview && entry.reply === undefined) {
      const text = await withTimeout(() => this.describe(event.reply), DESCRIBE_TIMEOUT_MS);
      entry.reply = notificationText(text, PREVIEW_LIMIT);
      if (this.queue.get(id) !== entry) return;
    }
    let devices = [];
    try {
      // A Worker that predates multi-device delivery rejects `devices`; such events go out
      // once more through the Worker's single configured device instead of being dropped.
      const loaded = entry.withoutDevices ? [] : this.readDevices();
      const resolved = loaded && typeof loaded.then === "function" ? await loaded : loaded;
      if (Array.isArray(resolved)) devices = resolved;
    } catch {}
    if (this.queue.get(id) !== entry || (this.requestsPaused && actionable(event))) return;
    const base = wireEvent(entry.reply ? { ...event, preview: entry.reply } : event, this.previews);
    const body = devices.length > 0 ? { ...base, devices } : base;
    let response;
    this.currentId = id;
    this.currentRequest = actionable(event);
    this.currentAbort = new AbortController();
    try {
      response = await this.fetch(this.config.pushUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.publishToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          this.currentAbort.signal,
        ]),
      });
    } catch {
      // A transport failure leaves the same event eligible for retry.
    } finally {
      this.currentId = undefined;
      this.currentRequest = false;
      this.currentAbort = undefined;
    }
    const retryable =
      !response || response.status === 409 || response.status === 429 || response.status >= 500;
    const retryAfter = response && retryable ? retryAfterMs(response, Date.now()) : 0;
    if (response) {
      const invalidTokens = await readInvalidTokens(response);
      if (invalidTokens.length > 0) {
        try {
          await this.pruneDevices(invalidTokens);
        } catch {}
      }
    }
    if (this.queue.get(id) !== entry) return;
    if (response?.status === 400 && devices.length > 0 && !entry.withoutDevices) {
      entry.withoutDevices = true;
      entry.nextAttemptAt = Date.now();
      return;
    }
    if (retryable) {
      const now = Date.now();
      const backoff = Math.min(30_000, 1000 * 2 ** entry.attempts++);
      entry.nextAttemptAt = now + Math.max(backoff, retryAfter);
      this.queue.delete(id);
      this.queue.set(id, entry);
      return;
    }
    this.queue.delete(id);
    if (response.ok) await this.acknowledge(id);
    else console.error(`Notification endpoint rejected an event (HTTP ${response.status})`);
  }
}

export function createHeartbeat({
  config,
  fetchImpl = fetch,
  readDevices = async () => [],
  pruneDevices = async () => {},
  isActive,
  intervalMs = 60_000,
  logger = console,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
}) {
  const heartbeatUrl = new URL("heartbeat", config.pushUrl);
  let timer;
  let unsupported = false;
  let consecutiveFailures = 0;

  const recordFailure = (detail) => {
    consecutiveFailures += 1;
    if (consecutiveFailures % 10 === 1) {
      logger.error(`Notification heartbeat failed (${detail})`);
    }
  };

  async function beat() {
    if (unsupported || !isActive()) return;
    let devices = [];
    try {
      const loaded = readDevices();
      const resolved = loaded && typeof loaded.then === "function" ? await loaded : loaded;
      if (Array.isArray(resolved)) devices = resolved;
    } catch {}
    if (unsupported || !isActive()) return;
    const body = {
      environmentId: config.environmentId,
      sentAt: Date.now(),
      ...(devices.length > 0 ? { devices } : {}),
    };
    let response;
    try {
      response = await fetchImpl(heartbeatUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.publishToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      recordFailure("connection");
      return;
    }
    if (response.status === 404) {
      await response.body?.cancel?.().catch(() => {});
      consecutiveFailures = 0;
      if (!unsupported) {
        unsupported = true;
        logger.log("Notification endpoint does not support heartbeats yet");
      }
      return;
    }
    if (response.status === 200) {
      consecutiveFailures = 0;
      const invalidTokens = await readInvalidTokens(response);
      if (invalidTokens.length > 0) {
        try {
          await pruneDevices(invalidTokens);
        } catch {}
      }
      return;
    }
    await response.body?.cancel?.().catch(() => {});
    recordFailure(`HTTP ${response.status}`);
  }

  async function sendStopping(timeoutMs = 3000) {
    try {
      const response = await fetchImpl(heartbeatUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.publishToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          environmentId: config.environmentId,
          sentAt: Date.now(),
          stopping: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response?.body?.cancel?.().catch(() => {});
    } catch {}
  }

  function start() {
    if (timer !== undefined) return;
    void beat();
    timer = setIntervalImpl(() => {
      void beat();
    }, intervalMs);
  }

  function stop() {
    if (timer === undefined) return;
    clearIntervalImpl(timer);
    timer = undefined;
  }

  return { start, stop, beat, sendStopping };
}

export function validateConfig(config) {
  if ("pairingCode" in config && ("t3Token" in config || "dpopPrivateKey" in config))
    throw new Error("Choose one watcher authentication method");
  if ("dpopPrivateKey" in config && !config.dpopPrivateKey) throw new Error("Invalid watcher key");
  for (const key of [
    "origin",
    "pairingCode" in config ? "pairingCode" : "t3Token",
    "publishToken",
    "pushUrl",
    "environmentId",
  ])
    if (typeof config[key] !== "string" || !config[key].trim())
      throw new Error(`Missing configuration: ${key}`);
  if (config.previews !== undefined && typeof config.previews !== "boolean")
    throw new Error("previews must be true or false");
  if (config.offlineAlerts !== undefined && typeof config.offlineAlerts !== "boolean")
    throw new Error("offlineAlerts must be true or false");
  const origin = new URL(config.origin),
    push = new URL(config.pushUrl);
  const loopback = (url) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    !loopback(origin) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("T3 origin must be a loopback HTTP(S) origin");
  if (
    !(push.protocol === "https:" || (push.protocol === "http:" && loopback(push))) ||
    push.username ||
    push.password ||
    push.hash
  )
    throw new Error("Push URL must use HTTPS");
  return config;
}

// Persist only after a complete baseline has arrived, before processing replay/live events.
export async function acceptShellItem(state, item, saveBaseline) {
  if (item.kind === "synchronized" && !state.initialized) {
    if (!state.baselined) throw new WatcherError("missing_baseline");
    await saveBaseline([...state.seen]);
  }
  state.item(item);
}

export function hasReadOnlyScope(session) {
  const scopes = session.permissions ?? session.scopes;
  return (
    session.authenticated === true &&
    Array.isArray(scopes) &&
    scopes.length === 1 &&
    scopes[0] === "orchestration:read"
  );
}
