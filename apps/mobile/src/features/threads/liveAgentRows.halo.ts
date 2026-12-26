// Halo's iPhone chat list shows each chat's running agents as slim rows right under it, and
// drops a row once its agent finishes.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { copySorted } from "@t3tools/shared/Array";
import * as DateTime from "effect/DateTime";

import { scopedThreadKey } from "../../lib/scopedEntities";

export interface LiveAgentRow {
  readonly key: string;
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly status: ThreadListStatus;
  readonly model: string;
}

export interface LiveAgentListItem {
  readonly type: "drawer-agent";
  readonly key: string;
  readonly row: LiveAgentRow;
  readonly parentTitle: string;
  /** The parent sits inside a project folder, so the agent indents past the folder's inset. */
  readonly indented: boolean;
  /** The parent's last agent, where the connector ends. */
  readonly last: boolean;
}

export const NO_LIVE_AGENTS: ReadonlyMap<string, ReadonlyArray<LiveAgentRow>> = new Map();

/** Subagent records from the detail of chats whose shell cannot name all their running agents. */
export type DetailSubagents = ReadonlyMap<string, ReadonlyArray<OrchestrationV2Subagent>>;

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

const isAgentLineage = (thread: EnvironmentThreadShell) =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true;

const runsItself = (thread: EnvironmentThreadShell) =>
  isAgentLineage(thread) && LIVE_STATUSES.has(resolveThreadListStatus(thread));

interface LiveChild {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly parentThreadId: EnvironmentThreadShell["id"];
  readonly title: string | undefined;
  readonly model: string | undefined;
  readonly orderMs: number;
}

// `chatsNeedingAgentDetail` and `liveAgentRowsByParent` run back-to-back on the same threads array.
const shellLiveChildrenCache = new WeakMap<
  ReadonlyArray<EnvironmentThreadShell>,
  ReadonlyArray<LiveChild>
>();

/**
 * Running agents the shells name: a delegated task runs its own turns, and a chat that paused on
 * its agents lists them as pending work. A provider's own subagent runs no turn of its own, so
 * while its chat's turn still runs only that chat's detail names it.
 */
function shellLiveChildren(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<LiveChild> {
  const cached = shellLiveChildrenCache.get(threads);
  if (cached !== undefined) return cached;
  const children: LiveChild[] = [];
  for (const thread of threads) {
    if (thread.lineage.parentThreadId !== null && runsItself(thread)) {
      children.push({
        environmentId: thread.environmentId,
        threadId: thread.id,
        parentThreadId: thread.lineage.parentThreadId,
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
        parentThreadId: thread.id,
        title: task.description,
        model: undefined,
        orderMs: Number.POSITIVE_INFINITY,
      });
    }
  }
  shellLiveChildrenCache.set(threads, children);
  return children;
}

/** Chats running more agents than their shells name, whose detail names the rest. */
export function chatsNeedingAgentDetail(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<{
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
}> {
  const named = new Map<string, Set<string>>();
  for (const child of shellLiveChildren(threads)) {
    const key = scopedThreadKey(child.environmentId, child.parentThreadId);
    const set = named.get(key) ?? new Set<string>();
    set.add(child.threadId);
    named.set(key, set);
  }
  return threads.flatMap((thread) =>
    thread.archivedAt === null &&
    (thread.runningSubagentCount ?? 0) >
      (named.get(scopedThreadKey(thread.environmentId, thread.id))?.size ?? 0)
      ? [{ environmentId: thread.environmentId, threadId: thread.id }]
      : [],
  );
}

/**
 * Running subagents by the key of the listed chat they belong to. Nested agents list under the
 * same chat, oldest first. Side chats and workflow steps live elsewhere and are left out.
 */
export function liveAgentRowsByParent(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  detail: DetailSubagents = new Map(),
): ReadonlyMap<string, ReadonlyArray<LiveAgentRow>> {
  const shellChildren = shellLiveChildren(threads);
  if (shellChildren.length === 0 && detail.size === 0) return NO_LIVE_AGENTS;
  const shellsByKey = new Map(
    threads.map((thread) => [scopedThreadKey(thread.environmentId, thread.id), thread] as const),
  );
  let children: ReadonlyArray<LiveChild> = shellChildren;
  if (detail.size > 0) {
    const merged: LiveChild[] = [...shellChildren];
    for (const [parentKey, subagents] of detail) {
      const parent = shellsByKey.get(parentKey);
      if (parent === undefined) continue;
      for (const subagent of subagents) {
        if (subagent.childThreadId === null || !isOrchestrationV2WorkActive(subagent.status)) {
          continue;
        }
        merged.push({
          environmentId: parent.environmentId,
          threadId: subagent.childThreadId,
          parentThreadId: parent.id,
          title: subagent.title ?? (subagent.prompt.trim() || undefined),
          model: subagent.model ?? undefined,
          orderMs: DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt),
        });
      }
    }
    children = merged;
  }
  if (children.length === 0) return NO_LIVE_AGENTS;
  const byParent = new Map<string, Array<{ row: LiveAgentRow; orderMs: number }>>();
  const placed = new Set<string>();
  for (const child of children) {
    const childKey = scopedThreadKey(child.environmentId, child.threadId);
    if (placed.has(childKey)) continue;
    const shell = shellsByKey.get(childKey);
    if (shell !== undefined && (shell.archivedAt !== null || !isAgentLineage(shell))) continue;
    const title = shell?.title ?? child.title;
    if (title === undefined) continue;
    // An agent without a shell yet sits under its chat's listed row.
    const parent = resolveListedAncestorThreadRef(
      shell === undefined
        ? { environmentId: child.environmentId, threadId: child.parentThreadId }
        : { environmentId: child.environmentId, threadId: child.threadId },
      threads,
    );
    // A broken chain resolves to the agent itself, which no row matches.
    if (parent.threadId === child.threadId) continue;
    placed.add(childKey);
    const status = shell === undefined ? "working" : resolveThreadListStatus(shell);
    const entry = {
      orderMs: shell === undefined ? child.orderMs : Date.parse(shell.createdAt),
      row: {
        key: `drawer-agent:${childKey}`,
        environmentId: child.environmentId,
        threadId: child.threadId,
        title,
        // A provider's own subagent reads idle on its shell; its record says it runs.
        status: LIVE_STATUSES.has(status) ? status : "working",
        model: shell?.modelSelection.model ?? child.model ?? "",
      },
    };
    const parentKey = scopedThreadKey(parent.environmentId, parent.threadId);
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(entry);
    else byParent.set(parentKey, [entry]);
  }
  if (byParent.size === 0) return NO_LIVE_AGENTS;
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

const sameRow = (left: LiveAgentRow, right: LiveAgentRow) =>
  left.key === right.key &&
  left.title === right.title &&
  left.status === right.status &&
  left.model === right.model;

export function sameLiveAgentRows(
  left: ReadonlyMap<string, ReadonlyArray<LiveAgentRow>>,
  right: ReadonlyMap<string, ReadonlyArray<LiveAgentRow>>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [parentKey, rows] of right) {
    const previous = left.get(parentKey);
    if (
      previous === undefined ||
      previous.length !== rows.length ||
      !rows.every((row, index) => sameRow(previous[index]!, row))
    ) {
      return false;
    }
  }
  return true;
}

export function liveAgentListItemsAreEqual(
  previous: LiveAgentListItem,
  item: LiveAgentListItem,
): boolean {
  return (
    previous.key === item.key &&
    previous.parentTitle === item.parentTitle &&
    previous.indented === item.indented &&
    previous.last === item.last &&
    sameRow(previous.row, item.row)
  );
}

/** Puts each chat's running agents right after its row. */
export function withLiveAgentRows<Item extends { readonly type: string }>(
  items: ReadonlyArray<Item>,
  rowsByParent: ReadonlyMap<string, ReadonlyArray<LiveAgentRow>>,
  parentOf: (
    item: Item,
  ) => { readonly key: string; readonly title: string; readonly indented: boolean } | null,
): ReadonlyArray<Item | LiveAgentListItem> {
  if (rowsByParent.size === 0) return items;
  const result: Array<Item | LiveAgentListItem> = [];
  // Row keys must stay unique, so a chat listed twice carries its agents only the first time.
  const placed = new Set<string>();
  for (const item of items) {
    result.push(item);
    const parent = parentOf(item);
    const rows = parent === null ? undefined : rowsByParent.get(parent.key);
    if (parent === null || rows === undefined || placed.has(parent.key)) continue;
    placed.add(parent.key);
    rows.forEach((row, index) =>
      result.push({
        type: "drawer-agent",
        key: row.key,
        row,
        parentTitle: parent.title,
        indented: parent.indented,
        last: index === rows.length - 1,
      }),
    );
  }
  return result;
}
