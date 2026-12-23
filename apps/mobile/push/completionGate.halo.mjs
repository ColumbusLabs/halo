import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

// A wake turn can start right after the work it waited on ends; same grace as the web gate.
export const COMPLETION_GRACE_MS = 5_000;

const APPROVALS = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission"]);

export const requestAlertKind = (req) =>
  req?.kind === "user_input" ? "input" : APPROVALS.has(req?.kind) ? "approval" : null;

export function isThreadUnfinished(thread) {
  const tasks = thread.pendingBackgroundTasks ?? [];
  return (
    thread.activityRunStatus != null ||
    // A card can outlive its run, and it already sent its own alert.
    requestAlertKind(thread.pendingRuntimeRequest) !== null ||
    backgroundWorkHoldsCompletion(tasks) ||
    backgroundWorkNeedsUserAction(tasks) ||
    // A progress wake is an update while anything it could be reporting on is left.
    (thread.latestRunBackgroundWake === true && tasks.some((task) => !isPullRequestWatchTask(task)))
  );
}

/** A wait outside the chat, such as a sign-in link, as the input request it amounts to. */
export function userWaitRequest(thread) {
  // Same pick and id as subagentUserWait in packages/shared/src/agentAwareness.ts.
  let task = null;
  for (const candidate of thread.pendingBackgroundTasks ?? []) {
    if (candidate.needsUserAction !== true) continue;
    const at = candidate.needsUserActionAt ?? "";
    if (task === null || at > task.at || (at === task.at && candidate.taskId > task.taskId)) {
      task = { taskId: candidate.taskId, at };
    }
  }
  if (task === null) return null;
  return {
    id: task.at === "" ? `background:${task.taskId}` : `background:${task.taskId}@${task.at}`,
    kind: "user_input",
    // The mark is stamped mid-turn but shows only once the turn ends, so its own time may be past
    // the alert lifetime. The event id keeps it to one alert.
    createdAt: Date.now(),
  };
}

/** Holds at most one finished run per thread until its work has stayed finished for the grace. */
export class CompletionGate {
  constructor(release) {
    this.release = release;
    this.held = new Map();
    this.paused = true;
  }
  has(threadId, runId) {
    const entry = this.held.get(threadId);
    return entry !== undefined && (runId === undefined || entry.thread.latestRunId === runId);
  }
  hold(thread) {
    let entry = this.held.get(thread.id);
    if (!entry) {
      entry = { thread, timer: undefined };
      this.held.set(thread.id, entry);
    } else if (
      entry.thread.latestRunId !== thread.latestRunId ||
      isThreadUnfinished(entry.thread) ||
      isThreadUnfinished(thread)
    ) {
      this.disarm(entry);
    }
    entry.thread = thread;
    this.arm(entry);
  }
  drop(threadId) {
    const entry = this.held.get(threadId);
    if (!entry) return;
    this.disarm(entry);
    this.held.delete(threadId);
  }
  retain(threadIds) {
    for (const threadId of this.held.keys()) {
      if (!threadIds.has(threadId)) this.drop(threadId);
    }
  }
  clear() {
    for (const threadId of this.held.keys()) this.drop(threadId);
  }
  pause() {
    this.paused = true;
    for (const entry of this.held.values()) this.disarm(entry);
  }
  resume() {
    this.paused = false;
    for (const entry of this.held.values()) this.arm(entry);
  }
  arm(entry) {
    if (this.paused || entry.timer !== undefined || isThreadUnfinished(entry.thread)) return;
    entry.timer = setTimeout(() => {
      this.held.delete(entry.thread.id);
      this.release(entry.thread);
    }, COMPLETION_GRACE_MS);
  }
  disarm(entry) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
}
