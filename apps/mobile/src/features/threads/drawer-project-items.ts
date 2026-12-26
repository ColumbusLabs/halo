import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";

import type { HomeProjectScope } from "../home/homeThreadList";
import type { ResolvedHomeListOptions } from "../home/home-list-options";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { ThreadListRowItem } from "./threadList";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";

/** The iPhone chat list always searches all environments and projects without changing saved filters. */
export function drawerListOptions(
  options: ResolvedHomeListOptions,
  isDrawer: boolean,
): ResolvedHomeListOptions {
  return isDrawer ? { ...options, selectedEnvironmentId: null, selectedProjectKey: null } : options;
}

export type ProjectThread = Extract<
  ThreadListRowItem,
  { readonly type: "list-thread" | "list-pending" }
>;

export type DrawerDateBucket =
  | { readonly kind: "today" | "yesterday" | "week" | "month" | "older" }
  | { readonly kind: "calendar"; readonly year: number; readonly month: number };

export type DrawerProjectItem =
  | {
      readonly type: "drawer-section-label";
      readonly key: string;
      readonly section: "pinned" | "projects" | "standalone" | "priority";
    }
  | {
      readonly type: "drawer-project";
      readonly key: string;
      readonly title: string;
      readonly projectKey: string;
      readonly pinned: boolean;
      readonly expanded: boolean;
      readonly count: number;
    }
  | { readonly type: "drawer-project-thread"; readonly key: string; readonly item: ProjectThread }
  | { readonly type: "drawer-project-empty"; readonly key: string; readonly projectKey: string }
  | {
      readonly type: "drawer-history";
      readonly key: string;
      readonly projectKey: string;
      readonly expanded: boolean;
      readonly count: number;
    }
  | {
      readonly type: "drawer-history-more";
      readonly key: string;
      readonly hiddenCount: number;
      readonly state: "loading" | "failed" | undefined;
    }
  | {
      readonly type: "drawer-project-more";
      readonly key: string;
      readonly projectKey: string;
      readonly hiddenCount: number;
      readonly showingAll: boolean;
    }
  | {
      readonly type: "drawer-section-more";
      readonly key: string;
      readonly sectionKey: string;
      readonly hiddenCount: number;
      readonly showingAll: boolean;
    }
  | { readonly type: "drawer-date-label"; readonly key: string; readonly bucket: DrawerDateBucket }
  | { readonly type: "drawer-chrono-thread"; readonly key: string; readonly item: ProjectThread };

export function showDrawerProjectGroups(enabled: boolean, searchQuery: string): boolean {
  return enabled && searchQuery.trim().length === 0;
}

function threadOf(item: ThreadListRowItem) {
  return item.type === "list-thread"
    ? item.item.thread
    : item.type === "list-pending"
      ? item.pendingTask
      : null;
}

function threadActivityTimestamp(item: Extract<ProjectThread, { readonly type: "list-thread" }>) {
  return (
    toSortableTimestamp(resolveThreadActivityTimestamp(item.item.thread) ?? undefined) ??
    toSortableTimestamp(item.item.thread.createdAt) ??
    Number.NEGATIVE_INFINITY
  );
}

export function isDrawerHistoryThread(item: ThreadListRowItem): boolean {
  return item.type === "list-thread" && item.item.variant === "slim" && !item.item.snoozed;
}

export interface DrawerHistory {
  readonly counts: ReadonlyMap<string, number>;
  readonly expandedKey: string | null;
  readonly rows: readonly ProjectThread[];
  readonly state: "loading" | "failed" | undefined;
}

/** A pinned chat leaves its project and date for the drawer's Pinned section until unpinned. */
function isPinnedChat(item: ThreadListRowItem): boolean {
  return item.type === "list-thread" && item.item.pinned;
}

function chronoRow(item: ProjectThread): DrawerProjectItem {
  return { type: "drawer-chrono-thread", key: `drawer-chrono:${item.key}`, item };
}

/** Pending drafts lead, then chats newest first. */
function sortProjectThreads(items: ReadonlyArray<ProjectThread>): ReadonlyArray<ProjectThread> {
  if (items.length <= 1) return items;
  const pending: ProjectThread[] = [];
  const unpinned: { readonly item: ProjectThread; readonly at: number; readonly index: number }[] =
    [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (item.type === "list-pending") {
      pending.push(item);
      continue;
    }
    unpinned.push({ item, at: threadActivityTimestamp(item), index });
  }
  unpinned.sort((left, right) => right.at - left.at || left.index - right.index);
  return [...pending, ...unpinned.map((entry) => entry.item)];
}

export const DRAWER_PROJECT_CHAT_LIMIT = 5;

/** The first chats an open project shows, plus any chat that must stay visible (the open one). */
export function limitProjectChats<T>(
  items: ReadonlyArray<T>,
  limit: number,
  keepVisible: (item: T) => boolean,
): { readonly visible: ReadonlyArray<T>; readonly hiddenCount: number } {
  if (items.length <= limit) return { visible: items, hiddenCount: 0 };
  const visible = items.filter((item, index) => index < limit || keepVisible(item));
  return { visible, hiddenCount: items.length - visible.length };
}

function sectionChatRows(
  sectionKey: string,
  items: ReadonlyArray<ProjectThread>,
  showAll: ReadonlySet<string>,
  keepVisible: (item: ProjectThread) => boolean,
): DrawerProjectItem[] {
  const all = showAll.has(sectionKey);
  const { visible, hiddenCount } = all
    ? { visible: items, hiddenCount: 0 }
    : limitProjectChats(items, DRAWER_PROJECT_CHAT_LIMIT, keepVisible);
  const rows = visible.map(chronoRow);
  if (hiddenCount > 0 || (all && items.length > DRAWER_PROJECT_CHAT_LIMIT)) {
    rows.push({
      type: "drawer-section-more",
      key: `drawer-section-more:${sectionKey}`,
      sectionKey,
      hiddenCount,
      showingAll: all,
    });
  }
  return rows;
}

/** Project copies are separate list rows so even expanded projects remain virtualized. */
export function drawerProjectItems(
  scopes: ReadonlyArray<HomeProjectScope>,
  listItems: ReadonlyArray<ThreadListRowItem>,
  expanded: ReadonlySet<string>,
  showAll: ReadonlySet<string> = new Set(),
  keepVisible: (item: ProjectThread) => boolean = () => false,
  history?: DrawerHistory,
): DrawerProjectItem[] {
  if (scopes.length === 0) return [];
  const scopeByProject = new Map(
    scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (ref) => [scopedProjectKey(ref.environmentId, ref.projectId), scope.key] as const,
      ),
    ),
  );
  const threadsByScope = new Map<string, ProjectThread[]>();
  const pinnedChats: ProjectThread[] = [];
  for (const item of listItems) {
    if (isPinnedChat(item)) {
      pinnedChats.push(item as ProjectThread);
      continue;
    }
    if (isDrawerHistoryThread(item)) continue;
    const thread = threadOf(item);
    if (!thread) continue;
    const scope = scopeByProject.get(scopedProjectKey(thread.environmentId, thread.projectId));
    if (!scope) continue;
    const items = threadsByScope.get(scope) ?? [];
    items.push(item as ProjectThread);
    threadsByScope.set(scope, items);
  }
  const standalone = scopes.find((scope) => scope.representative?.isScratch);
  const pinned = scopes.filter((scope) => scope !== standalone && scope.pinned);
  const unpinned = scopes.filter((scope) => scope !== standalone && !scope.pinned);
  const rows: DrawerProjectItem[] = [];
  const addHistory = (scope: HomeProjectScope, count: number) => {
    if (count === 0) return;
    const expanded = history?.expandedKey === scope.key;
    rows.push({
      type: "drawer-history",
      key: `drawer-history:${scope.key}`,
      projectKey: scope.key,
      expanded,
      count,
    });
    if (!expanded) return;
    for (const item of history.rows) {
      rows.push({
        type: "drawer-project-thread",
        key: `drawer-project-thread:${scope.key}:${item.key}`,
        item,
      });
    }
    const hiddenCount = Math.max(0, count - history.rows.length);
    if (hiddenCount > 0 || history.state !== undefined) {
      rows.push({
        type: "drawer-history-more",
        key: `drawer-history-more:${scope.key}`,
        hiddenCount,
        state: history.state,
      });
    }
  };
  const section = (name: "pinned" | "projects", group: ReadonlyArray<HomeProjectScope>) => {
    const chats = name === "pinned" ? pinnedChats : [];
    if (group.length === 0 && chats.length === 0) return;
    rows.push({ type: "drawer-section-label", key: `drawer-section:${name}`, section: name });
    rows.push(...sectionChatRows(`drawer-section:${name}`, chats, showAll, keepVisible));
    for (const scope of group) {
      const rawItems = threadsByScope.get(scope.key);
      const count = rawItems?.length ?? 0;
      const open = expanded.has(scope.key);
      rows.push({
        type: "drawer-project",
        key: "drawer-project:" + scope.key,
        projectKey: scope.key,
        title: scope.title,
        pinned: scope.pinned,
        expanded: open,
        count,
      });
      if (open) {
        const historyCount = history?.counts.get(scope.key) ?? 0;
        if (count === 0 && historyCount === 0) {
          rows.push({
            type: "drawer-project-empty",
            key: `drawer-project-empty:${scope.key}`,
            projectKey: scope.key,
          });
          continue;
        }
        const items = rawItems ? sortProjectThreads(rawItems) : [];
        const all = showAll.has(scope.key);
        const { visible, hiddenCount } = all
          ? { visible: items, hiddenCount: 0 }
          : limitProjectChats(items, DRAWER_PROJECT_CHAT_LIMIT, keepVisible);
        rows.push(
          ...visible.map((item) => ({
            type: "drawer-project-thread" as const,
            key: `drawer-project-thread:${scope.key}:${item.key}`,
            item,
          })),
        );
        if (hiddenCount > 0 || (all && items.length > DRAWER_PROJECT_CHAT_LIMIT)) {
          rows.push({
            type: "drawer-project-more",
            key: `drawer-project-more:${scope.key}`,
            projectKey: scope.key,
            hiddenCount,
            showingAll: all,
          });
        }
        addHistory(scope, historyCount);
      }
    }
  };
  section("pinned", pinned);
  section("projects", unpinned);
  if (standalone) {
    const items = sortProjectThreads(threadsByScope.get(standalone.key) ?? []);
    const historyCount = history?.counts.get(standalone.key) ?? 0;
    if (items.length > 0 || historyCount > 0) {
      rows.push({
        type: "drawer-section-label",
        key: "drawer-section:standalone",
        section: "standalone",
      });
      rows.push(...sectionChatRows("drawer-section:standalone", items, showAll, keepVisible));
      addHistory(standalone, historyCount);
    }
  }
  return rows;
}

const BUCKET_TODAY: DrawerDateBucket = { kind: "today" };
const BUCKET_YESTERDAY: DrawerDateBucket = { kind: "yesterday" };
const BUCKET_WEEK: DrawerDateBucket = { kind: "week" };
const BUCKET_MONTH: DrawerDateBucket = { kind: "month" };
const BUCKET_OLDER: DrawerDateBucket = { kind: "older" };

const MAX_DATE_EPOCH_MS = 8_640_000_000_000_000;

function createDrawerDateBucketer(now: Date): (timestamp: number) => DrawerDateBucket {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  const todayStart = new Date(year, month, day).getTime();
  const yesterdayStart = new Date(year, month, day - 1).getTime();
  const weekStart = new Date(year, month, day - 7).getTime();
  const monthStart = new Date(year, month, day - 30).getTime();
  return (timestamp: number): DrawerDateBucket => {
    if (!Number.isFinite(timestamp) || Math.abs(timestamp) > MAX_DATE_EPOCH_MS) return BUCKET_OLDER;
    if (timestamp >= todayStart) return BUCKET_TODAY;
    if (timestamp >= yesterdayStart) return BUCKET_YESTERDAY;
    if (timestamp >= weekStart) return BUCKET_WEEK;
    if (timestamp >= monthStart) return BUCKET_MONTH;
    const date = new Date(timestamp);
    return { kind: "calendar", year: date.getFullYear(), month: date.getMonth() };
  };
}

export function drawerDateBucket(timestamp: number, now: Date): DrawerDateBucket {
  return createDrawerDateBucketer(now)(timestamp);
}

function bucketKey(bucket: DrawerDateBucket) {
  return bucket.kind === "calendar" ? `${bucket.year}-${bucket.month}` : bucket.kind;
}

function drawerAttentionRank(
  item: Extract<ProjectThread, { readonly type: "list-thread" }>,
): number | null {
  const thread = item.item.thread;
  const status = resolveThreadListRowStatus(thread);
  const working = isThreadWorking(thread);
  if (
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited" ||
    (thread.interactionMode === "plan" && thread.hasActionableProposedPlan && !working)
  )
    return 0;
  if (status === "ready" && hasUnseenCompletion(thread)) return 1;
  if (working) return 2;
  return null;
}

export function chronologicalDrawerItems(
  listItems: ReadonlyArray<ThreadListRowItem>,
  now: Date,
  prioritize = false,
  collapsed: ReadonlySet<string> = new Set(),
  showAll: ReadonlySet<string> = new Set(),
  keepVisible: (item: ProjectThread) => boolean = () => false,
): DrawerProjectItem[] {
  const pending: ProjectThread[] = [];
  const pinned: ProjectThread[] = [];
  const priority: { readonly item: ProjectThread; readonly rank: number; readonly at: number }[] =
    [];
  const dated: { readonly item: ProjectThread; readonly at: number }[] = [];
  for (const item of listItems) {
    if (item.type === "list-pending") {
      if (prioritize) priority.push({ item, rank: 3, at: 0 });
      else pending.push(item);
    }
    if (item.type !== "list-thread") continue;
    if (isPinnedChat(item)) {
      pinned.push(item);
      continue;
    }
    if (item.item.snoozed || isDrawerHistoryThread(item)) continue;
    const at = threadActivityTimestamp(item);
    const rank = prioritize ? drawerAttentionRank(item) : null;
    if (rank === null) dated.push({ item, at });
    else priority.push({ item, rank, at });
  }
  dated.sort((left, right) => right.at - left.at);
  const rows: DrawerProjectItem[] = [];
  if (pinned.length > 0) {
    rows.push({ type: "drawer-section-label", key: "drawer-section:pinned", section: "pinned" });
    if (!collapsed.has("drawer-section:pinned")) {
      rows.push(...sectionChatRows("drawer-section:pinned", pinned, showAll, keepVisible));
    }
  }
  if (priority.length > 0) {
    priority.sort((left, right) => left.rank - right.rank || right.at - left.at);
    rows.push({
      type: "drawer-section-label",
      key: "drawer-section:priority",
      section: "priority",
    });
    if (!collapsed.has("drawer-section:priority")) {
      const items = priority.map((entry) => entry.item);
      rows.push(...sectionChatRows("drawer-section:priority", items, showAll, keepVisible));
    }
  }
  rows.push(...pending.map(chronoRow));
  const buckets: {
    readonly key: string;
    readonly bucket: DrawerDateBucket;
    readonly items: ProjectThread[];
  }[] = [];
  const bucketOf = createDrawerDateBucketer(now);
  for (const { item, at } of dated) {
    const bucket = bucketOf(at);
    const key = `drawer-date:${bucketKey(bucket)}`;
    const current = buckets.at(-1);
    if (current?.key === key) current.items.push(item);
    else buckets.push({ key, bucket, items: [item] });
  }
  for (const { key, bucket, items } of buckets) {
    rows.push({ type: "drawer-date-label", key, bucket });
    if (!collapsed.has(key)) rows.push(...sectionChatRows(key, items, showAll, keepVisible));
  }
  return rows;
}
