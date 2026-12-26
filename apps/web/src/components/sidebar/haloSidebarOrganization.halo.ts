// Halo's sidebar lists chats as the Halo mobile app does. This is mobile's
// `drawer-project-items.ts` on web's thread shells; keep the rules in step.
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

export type HaloSidebarOrganization = "priority" | "project" | "chronological";

const HALO_SIDEBAR_CHAT_LIMIT = 5;

/** The scope key of the History row outside the project view. */
export const HALO_ALL_HISTORY_KEY = "all";
export const HALO_AUTOMATIONS_SECTION_KEY = "section:automations";

export type HaloDateBucket =
  | { readonly kind: "today" | "yesterday" | "week" | "month" | "older" }
  | { readonly kind: "calendar"; readonly year: number; readonly month: number };

export interface HaloSidebarProject {
  readonly key: string;
  readonly pinned: boolean;
  /** Chats without a project; listed under their own heading, not as a folder. */
  readonly standalone: boolean;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
}

export interface HaloSidebarHistory {
  /** Finished chats per scope, loaded or not. */
  readonly counts: ReadonlyMap<string, number>;
  /** A scope's unloaded rows can contain both chats and automations. */
  readonly unknownCounts?: ReadonlySet<string>;
  readonly expandedKey: string | null;
  /** The open scope's finished chats, as far as they are loaded. */
  readonly rows: ReadonlyArray<EnvironmentThreadShell>;
  readonly state: "loading" | "failed" | undefined;
  /** The open chat when it is finished, listed even while its History is closed. */
  readonly openChat: { readonly key: string; readonly thread: EnvironmentThreadShell } | null;
}

export type HaloSidebarRow =
  | {
      readonly type: "section";
      readonly key: string;
      readonly section: "pinned" | "projects" | "standalone" | "priority" | "automations";
      /** Null for a heading that does not fold. */
      readonly expanded: boolean | null;
    }
  | {
      readonly type: "date";
      readonly key: string;
      readonly bucket: HaloDateBucket;
      readonly expanded: boolean;
    }
  | {
      readonly type: "project";
      readonly key: string;
      readonly projectKey: string;
      readonly expanded: boolean;
      /** Open chats in the folder, shown or not. */
      readonly chats: ReadonlyArray<EnvironmentThreadShell>;
    }
  | { readonly type: "project-empty"; readonly key: string; readonly projectKey: string }
  | { readonly type: "automation-empty"; readonly key: string }
  | {
      readonly type: "thread";
      readonly key: string;
      readonly thread: EnvironmentThreadShell;
      /** The folder the row sits in. */
      readonly projectKey: string | null;
      /** The foldable heading the row sits under, when that is not its folder. */
      readonly parentRow?: string | undefined;
    }
  | {
      readonly type: "show-more";
      readonly key: string;
      readonly groupKey: string;
      readonly projectKey: string | null;
      readonly parentRow?: string | undefined;
      readonly hiddenCount: number;
      readonly showingAll: boolean;
    }
  | {
      readonly type: "history";
      readonly key: string;
      readonly scopeKey: string;
      readonly projectKey: string | null;
      readonly expanded: boolean;
      readonly count: number | null;
    }
  | {
      readonly type: "history-more";
      readonly key: string;
      readonly projectKey: string | null;
      readonly parentRow: string;
      readonly hiddenCount: number | null;
      readonly state: "loading" | "failed" | undefined;
    };

export interface HaloSidebarListOptions {
  readonly showAll?: ReadonlySet<string> | undefined;
  /** The open chat: listed past a limit and inside anything folded. */
  readonly keepVisible?: ((thread: EnvironmentThreadShell) => boolean) | undefined;
}

export const haloThreadKey = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const NO_KEYS: ReadonlySet<string> = new Set();
const keepNone = () => false;

function threadRow(
  thread: EnvironmentThreadShell,
  projectKey: string | null,
  parentRow?: string,
): Extract<HaloSidebarRow, { type: "thread" }> {
  return { type: "thread", key: haloThreadKey(thread), thread, projectKey, parentRow };
}

/** The row id the History heading answers to in keyboard navigation. */
const historyRowId = (scopeKey: string, projectKey: string | null) =>
  projectKey === null ? "shelf:settled" : `history:${scopeKey}`;

function activityTimestamp(thread: EnvironmentThreadShell) {
  return (
    toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ??
    toSortableTimestamp(thread.createdAt) ??
    Number.NEGATIVE_INFINITY
  );
}

function newestFirst(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (threads.length <= 1) return threads;
  return threads
    .map((thread, index) => ({ thread, index, at: activityTimestamp(thread) }))
    .sort((left, right) => right.at - left.at || left.index - right.index)
    .map((entry) => entry.thread);
}

/** The first chats a section or folder shows, plus any chat that must stay visible. */
function limitHaloChats<T>(
  items: ReadonlyArray<T>,
  limit: number,
  keepVisible: (item: T) => boolean,
): { readonly visible: ReadonlyArray<T>; readonly hiddenCount: number } {
  if (items.length <= limit) return { visible: items, hiddenCount: 0 };
  const visible = items.filter((item, index) => index < limit || keepVisible(item));
  return { visible, hiddenCount: items.length - visible.length };
}

function chatRows(input: {
  readonly groupKey: string;
  readonly projectKey: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly expanded: boolean;
  readonly options: HaloSidebarListOptions;
  /** A foldable heading the chats sit under. */
  readonly parentRow?: string;
}): HaloSidebarRow[] {
  const { groupKey, projectKey, threads, expanded, options, parentRow } = input;
  const keepVisible = options.keepVisible ?? keepNone;
  if (!expanded) {
    return threads.filter(keepVisible).map((thread) => threadRow(thread, projectKey, parentRow));
  }
  const all = (options.showAll ?? NO_KEYS).has(groupKey);
  const { visible, hiddenCount } = all
    ? { visible: threads, hiddenCount: 0 }
    : limitHaloChats(threads, HALO_SIDEBAR_CHAT_LIMIT, keepVisible);
  const rows: HaloSidebarRow[] = visible.map((thread) => threadRow(thread, projectKey, parentRow));
  if (hiddenCount > 0 || (all && threads.length > HALO_SIDEBAR_CHAT_LIMIT)) {
    rows.push({
      type: "show-more",
      key: `show-more:${groupKey}`,
      groupKey,
      projectKey,
      parentRow,
      hiddenCount,
      showingAll: all,
    });
  }
  return rows;
}

function historyRows(
  history: HaloSidebarHistory | undefined,
  scopeKey: string,
  projectKey: string | null,
): HaloSidebarRow[] {
  const count = history?.counts.get(scopeKey) ?? 0;
  if (history === undefined || count === 0) return [];
  const expanded = history.expandedKey === scopeKey;
  const countUnknown = history.unknownCounts?.has(scopeKey) === true;
  const rows: HaloSidebarRow[] = [
    {
      type: "history",
      key: `history:${scopeKey}`,
      scopeKey,
      projectKey,
      expanded,
      count: countUnknown ? null : count,
    },
  ];
  const parentRow = historyRowId(scopeKey, projectKey);
  const listed = expanded ? history.rows : [];
  rows.push(...listed.map((thread) => threadRow(thread, projectKey, parentRow)));
  const openChat = history.openChat;
  const appendsOpenChat =
    openChat?.key === scopeKey &&
    !listed.some((t) => haloThreadKey(t) === haloThreadKey(openChat.thread));
  if (appendsOpenChat) rows.push(threadRow(openChat.thread, projectKey, parentRow));
  if (!expanded) return rows;
  // The open chat listed past the page is already on screen, so it is not "more".
  const hiddenCount = Math.max(0, count - listed.length - (appendsOpenChat ? 1 : 0));
  if (hiddenCount > 0 || history.state !== undefined) {
    rows.push({
      type: "history-more",
      key: `history-more:${scopeKey}`,
      projectKey,
      parentRow,
      hiddenCount: countUnknown ? null : hiddenCount,
      state: history.state,
    });
  }
  return rows;
}

export function haloAutomationRows(
  input: HaloSidebarListOptions & {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly expanded: boolean;
    readonly hasUnloaded: boolean;
    readonly state: HaloSidebarHistory["state"];
  },
): HaloSidebarRow[] {
  const { threads, expanded, hasUnloaded, state } = input;
  if (threads.length === 0 && !hasUnloaded && !expanded) return [];
  const key = HALO_AUTOMATIONS_SECTION_KEY;
  const rows: HaloSidebarRow[] = [
    { type: "section", key, section: "automations", expanded },
    ...chatRows({
      groupKey: key,
      projectKey: null,
      threads: newestFirst(threads),
      expanded,
      options: input,
      parentRow: key,
    }),
  ];
  if (expanded && (hasUnloaded || state !== undefined)) {
    if (rows.every((row) => row.type !== "show-more" || row.showingAll)) {
      rows.push({
        type: "history-more",
        key: "automations-more",
        projectKey: null,
        parentRow: key,
        hiddenCount: null,
        state,
      });
    }
  } else if (expanded && threads.length === 0) {
    rows.push({ type: "automation-empty", key: "automations-empty" });
  }
  return rows;
}

const EMPTY_PROJECT_CHATS: ReadonlyArray<EnvironmentThreadShell> = [];

/**
 * The project view: pinned chats and projects first, then the other projects, then chats
 * without a project. Pinned chats leave their folder until unpinned.
 */
export function haloProjectRows(
  input: HaloSidebarListOptions & {
    readonly projects: ReadonlyArray<HaloSidebarProject>;
    /** Pinned chats in pin order. */
    readonly pinned: ReadonlyArray<EnvironmentThreadShell>;
    /** Every other chat that is neither finished nor snoozed. */
    readonly chats: ReadonlyArray<EnvironmentThreadShell>;
    readonly expandedProjects: ReadonlySet<string>;
    readonly history?: HaloSidebarHistory | undefined;
  },
): HaloSidebarRow[] {
  const { projects, history } = input;
  if (projects.length === 0) return [];
  const projectKeyByRef = new Map<string, string>();
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i]!;
    for (let j = 0; j < project.projectRefs.length; j += 1) {
      projectKeyByRef.set(scopedProjectKey(project.projectRefs[j]!), project.key);
    }
  }
  const chatsByProject = new Map<string, EnvironmentThreadShell[]>();
  for (let i = 0; i < input.chats.length; i += 1) {
    const thread = input.chats[i]!;
    const key = projectKeyByRef.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    if (key === undefined) continue;
    const chats = chatsByProject.get(key);
    if (chats !== undefined) chats.push(thread);
    else chatsByProject.set(key, [thread]);
  }
  const standalone = projects.find((project) => project.standalone);
  const folders = projects.filter((project) => project !== standalone);
  const rows: HaloSidebarRow[] = [];
  const section = (
    name: "pinned" | "projects",
    group: ReadonlyArray<HaloSidebarProject>,
    pinnedChats: ReadonlyArray<EnvironmentThreadShell>,
  ) => {
    if (group.length === 0 && pinnedChats.length === 0) return;
    rows.push({ type: "section", key: `section:${name}`, section: name, expanded: null });
    for (const project of group) {
      const rawChats = chatsByProject.get(project.key);
      const chats = rawChats ? newestFirst(rawChats) : EMPTY_PROJECT_CHATS;
      const expanded = input.expandedProjects.has(project.key);
      rows.push({
        type: "project",
        key: `project:${project.key}`,
        projectKey: project.key,
        expanded,
        chats,
      });
      if (expanded && chats.length === 0 && (history?.counts.get(project.key) ?? 0) === 0) {
        rows.push({
          type: "project-empty",
          key: `project-empty:${project.key}`,
          projectKey: project.key,
        });
        continue;
      }
      rows.push(
        ...chatRows({
          groupKey: project.key,
          projectKey: project.key,
          threads: chats,
          expanded,
          options: input,
        }),
      );
      if (expanded) rows.push(...historyRows(history, project.key, project.key));
      else if (history?.openChat?.key === project.key) {
        rows.push(threadRow(history.openChat.thread, project.key));
      }
    }
    rows.push(
      ...chatRows({
        groupKey: `section:${name}`,
        projectKey: null,
        threads: pinnedChats,
        expanded: true,
        options: input,
      }),
    );
  };
  section(
    "pinned",
    folders.filter((project) => project.pinned),
    input.pinned,
  );
  section(
    "projects",
    folders.filter((project) => !project.pinned),
    [],
  );
  if (standalone) {
    const rawChats = chatsByProject.get(standalone.key);
    const chats = rawChats ? newestFirst(rawChats) : EMPTY_PROJECT_CHATS;
    if (chats.length > 0 || (history?.counts.get(standalone.key) ?? 0) > 0) {
      rows.push({
        type: "section",
        key: "section:standalone",
        section: "standalone",
        expanded: null,
      });
      rows.push(
        ...chatRows({
          groupKey: "section:standalone",
          projectKey: null,
          threads: chats,
          expanded: true,
          options: input,
        }),
      );
      rows.push(...historyRows(history, standalone.key, null));
    }
  }
  return rows;
}

interface DateBucketThresholds {
  readonly todayStart: number;
  readonly yesterdayStart: number;
  readonly weekStart: number;
  readonly monthStart: number;
}

function dateBucketThresholds(now: Date): DateBucketThresholds {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  return {
    todayStart: new Date(year, month, day).getTime(),
    yesterdayStart: new Date(year, month, day - 1).getTime(),
    weekStart: new Date(year, month, day - 7).getTime(),
    monthStart: new Date(year, month, day - 30).getTime(),
  };
}

// Maximum valid ECMAScript Date epoch timestamp (±8.64e15 ms).
const MAX_DATE_EPOCH_MS = 8.64e15;

function haloDateBucketWithThresholds(
  timestamp: number,
  thresholds: DateBucketThresholds,
): HaloDateBucket {
  if (!Number.isFinite(timestamp) || Math.abs(timestamp) > MAX_DATE_EPOCH_MS) {
    return { kind: "older" };
  }
  if (timestamp >= thresholds.todayStart) return { kind: "today" };
  if (timestamp >= thresholds.yesterdayStart) return { kind: "yesterday" };
  if (timestamp >= thresholds.weekStart) return { kind: "week" };
  if (timestamp >= thresholds.monthStart) return { kind: "month" };
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return { kind: "older" };
  return { kind: "calendar", year: date.getFullYear(), month: date.getMonth() };
}

export function haloDateBucket(timestamp: number, now: Date): HaloDateBucket {
  return haloDateBucketWithThresholds(timestamp, dateBucketThresholds(now));
}

function bucketKey(bucket: HaloDateBucket) {
  return bucket.kind === "calendar" ? `${bucket.year}-${bucket.month}` : bucket.kind;
}

/** Lower ranks need the user sooner; null means the chat belongs under its date. */
function attentionRank(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): number | null {
  const effective = lastVisitedAt === thread.lastVisitedAt ? thread : { ...thread, lastVisitedAt };
  const status = resolveThreadListRowStatus(effective);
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
  if (status === "ready" && hasUnseenCompletion(effective)) return 1;
  if (working) return 2;
  return null;
}

/** The Priority and Chronological views: pinned, then what needs the user, then date headings. */
export function haloChronologicalRows(
  input: HaloSidebarListOptions & {
    readonly pinned: ReadonlyArray<EnvironmentThreadShell>;
    readonly chats: ReadonlyArray<EnvironmentThreadShell>;
    readonly now: Date;
    readonly prioritize: boolean;
    readonly pinnedProjectKeys?: readonly string[];
    readonly collapsedSections: ReadonlySet<string>;
    readonly lastVisitedAt?: ((thread: EnvironmentThreadShell) => string | undefined) | undefined;
    readonly history?: HaloSidebarHistory | undefined;
  },
): HaloSidebarRow[] {
  const lastVisitedAt = input.lastVisitedAt ?? ((thread) => thread.lastVisitedAt ?? undefined);
  const priority: { thread: EnvironmentThreadShell; rank: number; at: number }[] = [];
  const dated: { thread: EnvironmentThreadShell; at: number }[] = [];
  for (const thread of input.chats) {
    const at = activityTimestamp(thread);
    const rank = input.prioritize ? attentionRank(thread, lastVisitedAt(thread)) : null;
    if (rank === null) dated.push({ thread, at });
    else priority.push({ thread, rank, at });
  }
  priority.sort((left, right) => left.rank - right.rank || right.at - left.at);
  dated.sort((left, right) => right.at - left.at);
  const rows: HaloSidebarRow[] = [];
  const foldedSection = (
    section: "pinned" | "priority",
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) => {
    const shortcuts = section === "pinned" ? (input.pinnedProjectKeys ?? []) : [];
    if (threads.length === 0 && shortcuts.length === 0) return;
    const key = `section:${section}`;
    const expanded = !input.collapsedSections.has(key);
    rows.push({ type: "section", key, section, expanded });
    if (expanded) {
      for (const projectKey of shortcuts) {
        rows.push({
          type: "project",
          key: `project:${projectKey}`,
          projectKey,
          expanded: false,
          chats: EMPTY_PROJECT_CHATS,
        });
      }
    }
    rows.push(
      ...chatRows({
        groupKey: key,
        projectKey: null,
        threads,
        expanded,
        options: input,
        parentRow: key,
      }),
    );
  };
  foldedSection("pinned", input.pinned);
  foldedSection(
    "priority",
    priority.map((entry) => entry.thread),
  );
  const thresholds = dateBucketThresholds(input.now);
  const buckets: { key: string; bucket: HaloDateBucket; threads: EnvironmentThreadShell[] }[] = [];
  for (const { thread, at } of dated) {
    const bucket = haloDateBucketWithThresholds(at, thresholds);
    const key = `date:${bucketKey(bucket)}`;
    const current = buckets.at(-1);
    if (current?.key === key) current.threads.push(thread);
    else buckets.push({ key, bucket, threads: [thread] });
  }
  for (const { key, bucket, threads } of buckets) {
    const expanded = !input.collapsedSections.has(key);
    rows.push({ type: "date", key, bucket, expanded });
    rows.push(
      ...chatRows({
        groupKey: key,
        projectKey: null,
        threads,
        expanded,
        options: input,
        parentRow: key,
      }),
    );
  }
  rows.push(...historyRows(input.history, HALO_ALL_HISTORY_KEY, null));
  return rows;
}
