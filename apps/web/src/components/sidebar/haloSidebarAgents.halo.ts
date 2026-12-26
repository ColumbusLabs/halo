// Each chat's running agents, listed right under it until they finish. This is mobile's
// `liveAgentRows.halo.ts` on web's thread shells; keep the rules in step.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  isListedThreadLineage,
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

/** O(depth) equivalent of `resolveListedAncestorThreadRef` using an already-built `shellsByKey` map. */
function resolveListedAncestorFromMap(
  ref: ScopedThreadRef,
  shellsByKey: ReadonlyMap<string, EnvironmentThreadShell>,
): ScopedThreadRef {
  const visited = new Set<string>();
  let current = ref;
  let currentKey = keyOf(current.environmentId, current.threadId);
  let thread = shellsByKey.get(currentKey);
  while (thread !== undefined) {
    let parent: ScopedThreadRef;
    if (!isListedThreadLineage(thread.lineage)) {
      if (thread.lineage.parentThreadId === null) return ref;
      parent = scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId);
    } else if (thread.delegatedFrom != null) {
      parent = scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId);
      const parentThread = shellsByKey.get(keyOf(parent.environmentId, parent.threadId));
      if (parentThread?.archivedAt !== null) return current;
    } else {
      return current;
    }
    if (visited.has(currentKey)) return ref;
    visited.add(currentKey);
    current = parent;
    currentKey = keyOf(current.environmentId, current.threadId);
    thread = shellsByKey.get(currentKey);
  }
  return ref;
}

function chatsNeedingAgentDetailFromChildren(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  liveChildren: ReadonlyArray<LiveChild>,
): ReadonlyArray<ScopedThreadRef> {
  let named: Map<string, Set<string>> | null = null;
  if (liveChildren.length > 0) {
    named = new Map();
    for (let i = 0; i < liveChildren.length; i += 1) {
      const child = liveChildren[i]!;
      const key = keyOf(child.parentEnvironmentId, child.parentThreadId);
      let set = named.get(key);
      if (set === undefined) {
        set = new Set();
        named.set(key, set);
      }
      set.add(keyOf(child.environmentId, child.threadId));
    }
  }
  const refs: ScopedThreadRef[] = [];
  for (let i = 0; i < threads.length; i += 1) {
    const thread = threads[i]!;
    if (thread.archivedAt !== null) continue;
    const running = thread.runningSubagentCount ?? 0;
    if (running === 0) continue;
    const known = named?.get(keyOf(thread.environmentId, thread.id))?.size ?? 0;
    if (running > known) {
      refs.push(scopeThreadRef(thread.environmentId, thread.id));
    }
  }
  return refs;
}

/** Chats running more agents than their shells name, whose detail names the rest. */
export function chatsNeedingAgentDetail(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<ScopedThreadRef> {
  return chatsNeedingAgentDetailFromChildren(threads, shellLiveChildren(threads));
}

function buildAgentRowsByParent(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  shellChildren: ReadonlyArray<LiveChild>,
  detail: HaloDetailSubagents,
): ReadonlyMap<string, ReadonlyArray<HaloAgentRow>> {
  if (shellChildren.length === 0 && detail.size === 0) return NO_HALO_AGENTS;

  const shellsByKey = new Map<string, EnvironmentThreadShell>();
  for (let i = 0; i < threads.length; i += 1) {
    const thread = threads[i]!;
    shellsByKey.set(keyOf(thread.environmentId, thread.id), thread);
  }

  const children = detail.size > 0 ? [...shellChildren] : shellChildren;
  if (detail.size > 0) {
    for (const [parentKey, subagents] of detail) {
      const parent = shellsByKey.get(parentKey);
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
        (children as LiveChild[]).push({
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
  }
  if (children.length === 0) return NO_HALO_AGENTS;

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
    const parent = resolveListedAncestorFromMap(
      shell === undefined
        ? scopeThreadRef(child.parentEnvironmentId, child.parentThreadId)
        : scopeThreadRef(child.environmentId, child.threadId),
      shellsByKey,
    );
    // A broken chain resolves to the agent itself, which no row matches.
    const parentKey = keyOf(parent.environmentId, parent.threadId);
    if (parentKey === childKey) continue;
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
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(entry);
    else byParent.set(parentKey, [entry]);
  }
  if (byParent.size === 0) return NO_HALO_AGENTS;
  const result = new Map<string, ReadonlyArray<HaloAgentRow>>();
  for (const [parentKey, entries] of byParent) {
    result.set(
      parentKey,
      entries.length === 1
        ? [entries[0]!.row]
        : copySorted(
            entries,
            (left, right) =>
              left.orderMs - right.orderMs || left.row.key.localeCompare(right.row.key),
          ).map((entry) => entry.row),
    );
  }
  return result;
}

/**
 * Single-pass helper for `agentRowsAtom`: scans shell children once, reads details only for chats
 * whose shell cannot name all running agents, and resolves rows using an O(1) `shellsByKey` map.
 */
export function resolveHaloAgentRows(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  readSubagents: (ref: ScopedThreadRef) => ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyMap<string, ReadonlyArray<HaloAgentRow>> {
  const shellChildren = shellLiveChildren(threads);
  const needingDetail = chatsNeedingAgentDetailFromChildren(threads, shellChildren);
  if (shellChildren.length === 0 && needingDetail.length === 0) return NO_HALO_AGENTS;
  const detail = new Map<string, ReadonlyArray<OrchestrationV2Subagent>>();
  for (let i = 0; i < needingDetail.length; i += 1) {
    const ref = needingDetail[i]!;
    detail.set(`${ref.environmentId}:${ref.threadId}`, readSubagents(ref));
  }
  return buildAgentRowsByParent(threads, shellChildren, detail);
}

/**
 * Running subagents by the key of the listed chat they belong to. Nested agents list under the
 * same chat, oldest first. Side chats and workflow steps live elsewhere and are left out.
 */
export function haloAgentRowsByParent(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  detail: HaloDetailSubagents = new Map(),
): ReadonlyMap<string, ReadonlyArray<HaloAgentRow>> {
  return buildAgentRowsByParent(threads, shellLiveChildren(threads), detail);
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
