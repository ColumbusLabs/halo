// Each chat's running agents, listed right under it until they finish. This is mobile's
// `liveAgentRows.halo.ts` on web's thread shells; keep the rules in step.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { copySorted } from "@t3tools/shared/Array";
import * as DateTime from "effect/DateTime";

export interface HaloAgentRow {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly status: ThreadListStatus;
  readonly model: string;
}

export const NO_HALO_AGENTS: ReadonlyMap<string, ReadonlyArray<HaloAgentRow>> = new Map();

/** Subagent records from the detail of chats whose shell cannot name all their running agents. */
export type HaloDetailSubagents = ReadonlyMap<string, ReadonlyArray<OrchestrationV2Subagent>>;

// Offline is left out: an unreachable agent's state is unknown, and its parent says so.
const LIVE_STATUSES: ReadonlySet<ThreadListStatus> = new Set([
  "preparing",
  "working",
  "waiting",
  "approval",
  "input",
  "connecting",
  "reconnecting",
]);

const keyOf = (
  environmentId: ScopedThreadRef["environmentId"],
  threadId: ScopedThreadRef["threadId"],
) => scopedThreadKey(scopeThreadRef(environmentId, threadId));

const isAgentLineage = (thread: EnvironmentThreadShell) =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true;

const isAgentOrDelegated = (thread: EnvironmentThreadShell) =>
  isAgentLineage(thread) || thread.delegatedFrom != null;

interface LiveChild {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly threadId: ScopedThreadRef["threadId"];
  readonly parentEnvironmentId: ScopedThreadRef["environmentId"];
  readonly parentThreadId: ScopedThreadRef["threadId"];
  readonly title: string | undefined;
  readonly model: string | undefined;
  readonly orderMs: number;
}

/**
 * Running agents the shells name: a delegated task runs its own turns, and a chat that paused on
 * its agents lists them as pending work. A provider's own subagent runs no turn of its own, so
 * while its chat's turn still runs only that chat's detail names it.
 */
function shellLiveChildren(threads: ReadonlyArray<EnvironmentThreadShell>): LiveChild[] {
  const children: LiveChild[] = [];
  for (const thread of threads) {
    if (
      thread.lineage.parentThreadId !== null &&
      isAgentLineage(thread) &&
      LIVE_STATUSES.has(resolveThreadListStatus(thread))
    ) {
      children.push({
        environmentId: thread.environmentId,
        threadId: thread.id,
        parentEnvironmentId: thread.environmentId,
        parentThreadId: thread.lineage.parentThreadId,
        title: undefined,
        model: undefined,
        orderMs: Date.parse(thread.createdAt),
      });
    } else if (
      thread.delegatedFrom != null &&
      thread.archivedAt === null &&
      LIVE_STATUSES.has(resolveThreadListStatus(thread))
    ) {
      children.push({
        environmentId: thread.environmentId,
        threadId: thread.id,
        parentEnvironmentId: thread.delegatedFrom.environmentId,
        parentThreadId: thread.delegatedFrom.threadId,
        title: undefined,
        model: undefined,
        orderMs: Date.parse(thread.createdAt),
      });
    }
    for (const task of thread.pendingBackgroundTasks) {
      if (task.kind !== "subagent" || task.childThreadId == null) continue;
      children.push({
        environmentId: thread.environmentId,
        threadId: task.childThreadId,
        parentEnvironmentId: thread.environmentId,
        parentThreadId: thread.id,
        title: task.description,
        model: undefined,
        orderMs: Number.POSITIVE_INFINITY,
      });
    }
  }
  return children;
}

/** Chats running more agents than their shells name, whose detail names the rest. */
export function chatsNeedingAgentDetail(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<ScopedThreadRef> {
  const named = new Map<string, Set<string>>();
  for (const child of shellLiveChildren(threads)) {
    const key = keyOf(child.parentEnvironmentId, child.parentThreadId);
    const set = named.get(key) ?? new Set<string>();
    set.add(keyOf(child.environmentId, child.threadId));
    named.set(key, set);
  }
  return threads.flatMap((thread) =>
    thread.archivedAt === null &&
    (thread.runningSubagentCount ?? 0) >
      (named.get(keyOf(thread.environmentId, thread.id))?.size ?? 0)
      ? [scopeThreadRef(thread.environmentId, thread.id)]
      : [],
  );
}

/**
 * Running subagents by the key of the listed chat they belong to. Nested agents list under the
 * same chat, oldest first. Side chats and workflow steps live elsewhere and are left out.
 */
export function haloAgentRowsByParent(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  detail: HaloDetailSubagents = new Map(),
): ReadonlyMap<string, ReadonlyArray<HaloAgentRow>> {
  const children = shellLiveChildren(threads);
  for (const [parentKey, subagents] of detail) {
    const parent = threads.find((thread) => keyOf(thread.environmentId, thread.id) === parentKey);
    if (parent === undefined) continue;
    for (const subagent of subagents) {
      if (!isOrchestrationV2WorkActive(subagent.status)) continue;
      const target =
        subagent.childThreadId !== null
          ? scopeThreadRef(parent.environmentId, subagent.childThreadId)
          : subagent.remoteChild !== undefined
            ? scopeThreadRef(subagent.remoteChild.environmentId, subagent.remoteChild.threadId)
            : null;
      if (target === null) continue;
      children.push({
        environmentId: target.environmentId,
        threadId: target.threadId,
        parentEnvironmentId: parent.environmentId,
        parentThreadId: parent.id,
        title: subagent.title ?? (subagent.prompt.trim() || undefined),
        model: subagent.model ?? undefined,
        orderMs: DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt),
      });
    }
  }
  if (children.length === 0) return NO_HALO_AGENTS;

  const shellsByKey = new Map(
    threads.map((thread) => [keyOf(thread.environmentId, thread.id), thread] as const),
  );
  const byParent = new Map<string, Array<{ row: HaloAgentRow; orderMs: number }>>();
  const placed = new Set<string>();
  for (const child of children) {
    const childKey = keyOf(child.environmentId, child.threadId);
    if (placed.has(childKey)) continue;
    const shell = shellsByKey.get(childKey);
    if (shell !== undefined && (shell.archivedAt !== null || !isAgentOrDelegated(shell))) continue;
    const title = shell?.title ?? child.title;
    if (title === undefined) continue;
    // An agent without a shell yet sits under its chat's listed row.
    const parent = resolveListedAncestorThreadRef(
      shell === undefined
        ? scopeThreadRef(child.parentEnvironmentId, child.parentThreadId)
        : scopeThreadRef(child.environmentId, child.threadId),
      threads,
    );
    // A broken chain resolves to the agent itself, which no row matches.
    if (keyOf(parent.environmentId, parent.threadId) === childKey) continue;
    placed.add(childKey);
    const status = shell === undefined ? "working" : resolveThreadListStatus(shell);
    const entry = {
      orderMs: shell === undefined ? child.orderMs : Date.parse(shell.createdAt),
      row: {
        key: childKey,
        ref: scopeThreadRef(child.environmentId, child.threadId),
        title,
        // A provider's own subagent reads idle on its shell; its record says it runs.
        status: LIVE_STATUSES.has(status) ? status : ("working" as const),
        model: shell?.modelSelection.model ?? child.model ?? "",
      },
    };
    const parentKey = keyOf(parent.environmentId, parent.threadId);
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(entry);
    else byParent.set(parentKey, [entry]);
  }
  if (byParent.size === 0) return NO_HALO_AGENTS;
  return new Map(
    [...byParent].map(([parentKey, entries]) => [
      parentKey,
      copySorted(
        entries,
        (left, right) => left.orderMs - right.orderMs || left.row.key.localeCompare(right.row.key),
      ).map((entry) => entry.row),
    ]),
  );
}

export function sameHaloAgentRows(
  left: ReadonlyMap<string, ReadonlyArray<HaloAgentRow>>,
  right: ReadonlyMap<string, ReadonlyArray<HaloAgentRow>>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [parentKey, rows] of right) {
    const previous = left.get(parentKey);
    if (
      previous === undefined ||
      previous.length !== rows.length ||
      !rows.every((row, index) => {
        const other = previous[index]!;
        return (
          other.key === row.key &&
          other.title === row.title &&
          other.status === row.status &&
          other.model === row.model
        );
      })
    ) {
      return false;
    }
  }
  return true;
}
