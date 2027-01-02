// Halo's sidebar chat list, organized like the Halo mobile app's: pinned chats first, then by
// priority, project or date, five chats at a time, with running agents under their chat.
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  filterThreadListByAutomation,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { unloadedOlderSettledCount } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useDraggable } from "@dnd-kit/core";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale, plural, part } from "gt-react";
import { BellIcon, ChevronDownIcon, ListFilterIcon, FolderIcon, HistoryIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { textDirection } from "~/textDirection";
import { threadPopoutsSupported } from "~/threadPopoutStore";
import { HaloWorkingStatusIcon } from "../chat/HaloWorkingDots.halo";
import { haloModelAccentColor } from "../chat/modelPresets.halo";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import {
  NO_HALO_AGENTS,
  resolveHaloAgentRows,
  sameHaloAgentRows,
  type HaloAgentRow,
} from "./haloSidebarAgents.halo";
import {
  HALO_AUTOMATIONS_SECTION_KEY,
  haloAutomationRows,
  haloChronologicalRows,
  haloProjectRows,
  haloThreadKey,
  type HaloDateBucket,
  type HaloSidebarOrganization,
  type HaloSidebarProject,
  type HaloSidebarRow,
} from "./haloSidebarOrganization.halo";
import { useHaloSidebarPreferences } from "./haloSidebarPreferences.halo";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { resolveThreadStatusPresentation, TopStatusIcon } from "./SidebarThreadRow";
import { useHaloSidebarHistory } from "./useHaloSidebarHistory.halo";

type HaloListRow =
  | HaloSidebarRow
  | {
      readonly type: "snoozed";
      readonly key: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly type: "agent";
      readonly key: string;
      readonly agent: HaloAgentRow;
      readonly parentKey: string;
      readonly parentTitle: string;
      /** The parent sits inside a project folder, so the agent indents past the folder. */
      readonly indented: boolean;
      /** The parent's last agent, where the connector ends. */
      readonly last: boolean;
    };

const NO_AGENTS_ATOM = Atom.make(NO_HALO_AGENTS);
const NO_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];
const NO_SUBAGENTS: ReadonlyArray<
  NonNullable<
    ReturnType<ReturnType<typeof environmentThreadDetails.subagentsSourceAtom>["read"]>
  >["subagents"][number]
> = [];
const NOOP_DROP_PROJECT = () => {};

function sameArrayElements<T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function createArraySelector<T>() {
  let previous: ReadonlyArray<T> | undefined;
  return (items: ReadonlyArray<T>) => {
    if (previous !== undefined && sameArrayElements(previous, items)) return previous;
    previous = items;
    return items;
  };
}

function useStableArray<T>(items: ReadonlyArray<T>): ReadonlyArray<T> {
  const [select] = useState(createArraySelector<T>);
  return select(items);
}

const CALENDAR_LABEL_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatCalendarBucketLabel(locale: string, year: number, month: number, sameYear: boolean) {
  const key = `${locale}|${sameYear ? 0 : 1}`;
  let formatter = CALENDAR_LABEL_FORMATTERS.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: "long",
      ...(sameYear ? {} : { year: "numeric" }),
    });
    if (CALENDAR_LABEL_FORMATTERS.size > 32) CALENDAR_LABEL_FORMATTERS.clear();
    CALENDAR_LABEL_FORMATTERS.set(key, formatter);
  }
  return formatter.format(new Date(year, month));
}

// Quiet shells skip streaming churn; the map only changes when an agent starts, finishes, or
// changes title or status. Only a chat running agents its shell cannot name opens its detail.
const agentRowsAtom = (() => {
  let previous = NO_HALO_AGENTS;
  return Atom.make((get) => {
    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    const next = resolveHaloAgentRows(
      threads,
      (ref) => get(environmentThreadDetails.subagentsSourceAtom(ref))?.subagents ?? NO_SUBAGENTS,
    );
    if (sameHaloAgentRows(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("halo-sidebar-agent-rows"));
})();

export interface HaloSidebarChatsInput {
  /** The project groups the sidebar's filter shows, pinned first. */
  readonly projects: ReadonlyArray<SidebarProjectSnapshot>;
  readonly pinCandidates: readonly SidebarProjectSnapshot[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly pinnedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledCount: number;
  readonly catalog: ReturnType<typeof useOlderSettledShelf>["environments"];
  readonly snoozedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleSnoozedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly snoozedExpanded: boolean;
  /** Every listed chat. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly routeThreadKey: string | null;
  readonly renamingThreadKey: string | null;
  readonly isSearching: boolean;
}

function buildSidebarProjects(
  rawProjects: ReadonlyArray<SidebarProjectSnapshot>,
  listedProjects: ReadonlySet<string>,
  catalog: ReturnType<typeof useOlderSettledShelf>["environments"],
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<HaloSidebarProject> {
  const olderOf = (environmentId: EnvironmentId) => catalog.get(environmentId)?.older ?? null;
  const holdsUnloadedChats = (projectRefs: SidebarProjectSnapshot["memberProjectRefs"]) =>
    unloadedOlderSettledCount({
      olderSettled: olderOf,
      scopes: resolveOlderSettledScopes({ environmentIds, projectRefs }),
      threads: NO_THREADS,
    }) > 0;
  return rawProjects
    .filter(
      (group) =>
        !group.archived ||
        group.memberProjectRefs.some((ref) => listedProjects.has(scopedProjectKey(ref))) ||
        holdsUnloadedChats(group.memberProjectRefs),
    )
    .map((group) => ({
      key: group.projectKey,
      pinned: group.pinned && !group.archived,
      standalone: group.isScratch === true,
      projectRefs: group.memberProjectRefs,
    }));
}

function buildSnoozedRows(
  snoozedThreads: ReadonlyArray<EnvironmentThreadShell>,
  visibleSnoozedThreads: ReadonlyArray<EnvironmentThreadShell>,
  snoozedExpanded: boolean,
): ReadonlyArray<HaloListRow> {
  const snoozedCount = filterThreadListByAutomation(snoozedThreads, false).length;
  if (snoozedCount === 0) return [];
  return [
    {
      type: "snoozed",
      key: "snoozed",
      count: snoozedCount,
      expanded: snoozedExpanded,
    },
    ...filterThreadListByAutomation(visibleSnoozedThreads, false).map((thread): HaloListRow => ({
      type: "thread",
      key: haloThreadKey(thread),
      thread,
      projectKey: null,
    })),
  ];
}

function combineAndExpandAgentRows(
  mainRows: ReadonlyArray<HaloListRow>,
  snoozedRows: ReadonlyArray<HaloListRow>,
  automationRows: ReadonlyArray<HaloListRow>,
  agents: ReadonlyMap<string, ReadonlyArray<HaloAgentRow>>,
): ReadonlyArray<HaloListRow> {
  const combined =
    snoozedRows.length === 0 && automationRows.length === 0
      ? mainRows
      : [...mainRows, ...snoozedRows, ...automationRows];
  if (agents.size === 0) return combined;
  const expanded: HaloListRow[] = [];
  for (let i = 0; i < combined.length; i += 1) {
    const row = combined[i]!;
    expanded.push(row);
    if (row.type !== "thread") continue;
    const children = agents.get(row.key);
    if (children === undefined) continue;
    for (let index = 0; index < children.length; index += 1) {
      const agent = children[index]!;
      expanded.push({
        type: "agent",
        key: `agent:${agent.key}`,
        agent,
        parentKey: row.key,
        parentTitle: row.thread.title,
        indented: row.projectKey !== null,
        last: index === children.length - 1,
      });
    }
  }
  return expanded;
}

function indexSidebarRows(rows: ReadonlyArray<HaloListRow>) {
  const threadByKey = new Map<string, EnvironmentThreadShell>();
  const threadKeys: string[] = [];
  const layoutParts: string[] = [];
  const expansionParts: (string | boolean)[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    layoutParts.push(row.key);
    if (row.type === "thread") {
      threadByKey.set(row.key, row.thread);
      threadKeys.push(row.key);
    }
    if (row.type === "show-more") {
      expansionParts.push(row.showingAll);
    } else if ("expanded" in row) {
      expansionParts.push(`${row.key}=${row.expanded}`);
    } else {
      expansionParts.push("");
    }
  }
  return {
    threadByKey,
    threadKeys,
    layoutKey: layoutParts.join("\n"),
    expansionKey: expansionParts.join(),
  };
}

function buildGroupByKey(
  rawProjects: ReadonlyArray<SidebarProjectSnapshot>,
  shortcuts: ReadonlyArray<SidebarProjectSnapshot>,
): Map<string, SidebarProjectSnapshot> {
  const map = new Map<string, SidebarProjectSnapshot>();
  for (let i = 0; i < rawProjects.length; i += 1) {
    const group = rawProjects[i]!;
    map.set(group.projectKey, group);
  }
  for (let i = 0; i < shortcuts.length; i += 1) {
    const group = shortcuts[i]!;
    map.set(group.projectKey, group);
  }
  return map;
}

/** The rows to draw, and the order jumps, traversal and range selection follow. */
export function useHaloSidebarChats(input: HaloSidebarChatsInput) {
  const {
    projects: rawProjects,
    pinCandidates,
    scopedProjectKeys,
    environmentIds: rawEnvironmentIds,
    pinnedThreads,
    activeThreads,
    workingThreads,
    settledThreads,
    settledCount,
    catalog,
    snoozedThreads,
    visibleSnoozedThreads,
    snoozedExpanded,
    threads,
    routeThreadKey,
    renamingThreadKey,
    isSearching,
  } = input;

  const preferences = useHaloSidebarPreferences();
  const {
    organization,
    collapsedSections,
    expandedProjects,
    toggleSection: toggleStoredSection,
    toggleProject: toggleStoredProject,
  } = preferences;
  const byProject = organization === "project";
  const byPriority = organization === "priority";
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const [automationOlderLimit, setAutomationOlderLimit] = useState<number | null>(null);
  const now = useNowMinute();
  // Only Priority reads visits, so a visit elsewhere re-renders nothing here.
  const visitedByKey = useUiStateStore((state) =>
    byPriority ? state.threadLastVisitedAtById : undefined,
  );
  const agents = useAtomValue(isSearching ? NO_AGENTS_ATOM : agentRowsAtom);

  // Sidebar.tsx passes freshly spread/filtered wrapper arrays on every render; stabilize by
  // element identity so React Compiler memoizes projects, history, and row sorts across renders.
  const rawProjectsStable = useStableArray(rawProjects);
  const environmentIds = useStableArray(rawEnvironmentIds);
  const pinnedThreadsStable = useStableArray(pinnedThreads);
  const activeThreadsStable = useStableArray(activeThreads);

  const listedProjects = new Set(
    filterThreadListByAutomation(threads, false).map((thread) =>
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    ),
  );
  // An archived project keeps a folder only while it holds chats, loaded or still on the server,
  // never under Pinned.
  const projects = buildSidebarProjects(rawProjectsStable, listedProjects, catalog, environmentIds);

  const history = useHaloSidebarHistory(
    byProject,
    projects,
    expandedProjects,
    scopedProjectKeys,
    environmentIds,
    threads,
    settledThreads,
    settledCount,
    catalog,
    routeThreadKey,
  );

  // Run all hooks before pure row derivations so React Compiler can memoize mainRows, snoozedRows,
  // automationRows, rows, threadByKey, and groupByKey without hook-interleaving scope breaks.
  const automationShelfScopes = resolveOlderSettledScopes({ environmentIds, scopedProjectKeys });
  const automationShelf = useOlderSettledShelf({
    scopes: automationShelfScopes,
    expanded: automationOlderLimit !== null,
    visibleCount: automationOlderLimit ?? 0,
  });
  const automationShelfListed = settledThreads.filter(automationShelf.isListed);
  useOlderSettledShelfGrowth(automationShelf, automationShelfListed);

  const nowDate = new Date(`${now}:00.000Z`);
  const nonAutoPinned = filterThreadListByAutomation(pinnedThreadsStable, false);
  const nonAutoChats = filterThreadListByAutomation(
    [...activeThreadsStable, ...workingThreads],
    false,
  );
  const keepVisible = (thread: EnvironmentThreadShell) => {
    const key = haloThreadKey(thread);
    // A rename ends when its row leaves the list, so other chats never push that row out.
    return key === routeThreadKey || key === renamingThreadKey;
  };
  const shortcuts = byProject
    ? []
    : pinCandidates.filter((group) => group.pinned && !group.archived && !group.isScratch);
  const pinnedProjectKeys = shortcuts.map((group) => group.projectKey);

  const mainRows: ReadonlyArray<HaloListRow> = byProject
    ? haloProjectRows({
        pinned: nonAutoPinned,
        chats: nonAutoChats,
        showAll,
        keepVisible,
        history: history.history,
        projects,
        expandedProjects,
      })
    : haloChronologicalRows({
        pinned: nonAutoPinned,
        chats: nonAutoChats,
        showAll,
        keepVisible,
        history: history.history,
        now: nowDate,
        pinnedProjectKeys,
        prioritize: byPriority,
        collapsedSections,
        lastVisitedAt: (thread) =>
          resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedByKey?.[haloThreadKey(thread)]),
      });

  const snoozedRows = buildSnoozedRows(snoozedThreads, visibleSnoozedThreads, snoozedExpanded);

  const automationState = automationShelf.loading
    ? "loading"
    : automationShelf.failed
      ? "failed"
      : undefined;
  const automationRows = haloAutomationRows({
    threads: filterThreadListByAutomation(threads, true),
    expanded: automationOlderLimit !== null,
    hasUnloaded: settledCount > settledThreads.length,
    state: automationState,
    keepVisible,
    showAll,
  });

  const rows = combineAndExpandAgentRows(mainRows, snoozedRows, automationRows, agents);
  const { threadByKey, threadKeys, layoutKey, expansionKey } = indexSidebarRows(rows);
  const groupByKey = buildGroupByKey(rawProjectsStable, shortcuts);

  const toggleShowAll = (key: string) =>
    setShowAll((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const toggleSection = (key: string) => {
    if (key === HALO_AUTOMATIONS_SECTION_KEY) {
      if (automationOlderLimit !== null && showAll.has(key)) toggleShowAll(key);
      setAutomationOlderLimit((current) => (current === null ? 0 : null));
      return;
    }
    if (!collapsedSections.has(key) && showAll.has(key)) toggleShowAll(key);
    toggleStoredSection(key);
  };

  const showMoreAutomations = () => {
    if (automationShelf.loading) return;
    automationShelf.retry();
    if (automationShelf.failed) return;
    setAutomationOlderLimit(automationShelfListed.length + THREAD_LIST_SETTLED_PAGE_COUNT);
  };

  const toggleProject = (key: string) => {
    if (expandedProjects.has(key)) {
      history.close(key);
      if (showAll.has(key)) toggleShowAll(key);
    }
    toggleStoredProject(key);
  };

  const hasProjectRows =
    shortcuts.length > 0 || (byProject && projects.some((project) => !project.standalone));

  return {
    rows,
    /** The local year the date headings count from, matching their buckets. */
    year: nowDate.getFullYear(),
    /** The chat row the route highlights; a subagent route highlights its parent chat. */
    routeRowThreadKey: routeThreadKey,
    threadByKey,
    threadKeys,
    byProject,
    byPriority,
    hasProjectRows,
    layoutKey,
    /** Changes when something opens or closes, which moves rows that did not change. */
    expansionKey,
    groupByKey,
    toggleSection,
    toggleShowAll,
    toggleHistory: history.toggle,
    showMoreHistory: history.showMore,
    showMoreAutomations,
    toggleProject,
  };
}

export type HaloSidebarChatsModel = ReturnType<typeof useHaloSidebarChats>;

const MORE_ROW_CLASS_NAME =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:cursor-default";

const BUSY_STATUSES = new Set(["preparing", "working", "waiting", "connecting", "reconnecting"]);

/** A running agent under its chat; it opens the agent's own chat. */
function AgentRow(props: {
  readonly row: Extract<HaloListRow, { type: "agent" }>;
  readonly byPriority: boolean;
  readonly isActive: boolean;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { agent, parentKey, parentTitle, indented, last } = props.row;
  const popoutsEnabled = useClientSettings((settings) => settings.threadPopoutWindowsEnabled);
  const connected = useConnectedEnvironmentIds().includes(agent.ref.environmentId);
  const { setNodeRef, listeners } = useDraggable({
    id: agent.key,
    disabled: !threadPopoutsSupported || !popoutsEnabled || !connected,
  });
  const direction = textDirection(agent.title);
  const [tooltip, setTooltip] = useState<"idle" | "measuring" | "visible">("idle");
  const observeTitle = (measure: HTMLSpanElement | null) => {
    const title = measure?.parentElement;
    if (!measure || !title) return;
    return observeResize([title, measure], () =>
      setTooltip(
        measure.getBoundingClientRect().width > title.getBoundingClientRect().width
          ? "visible"
          : "measuring",
      ),
    );
  };
  const busy = BUSY_STATUSES.has(agent.status);
  const status = busy
    ? null
    : resolveThreadStatusPresentation(gt, {
        status: agent.status,
        goal: false,
        woke: false,
        unread: false,
      });
  const statusText = busy ? gt({ context: "thread status" })`Working` : status?.label;
  const button = (
    <button
      type="button"
      ref={setNodeRef}
      {...listeners}
      data-sidebar-row={`agent:${agent.key}`}
      data-sidebar-parent={parentKey}
      aria-current={props.isActive ? "page" : undefined}
      aria-label={[gt`Agent ${{ title: agent.title }}, in ${{ chat: parentTitle }}`, statusText]
        .filter(Boolean)
        .join(", ")}
      onClick={() => props.onOpenThread(agent.ref)}
      className={cn(
        "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pe-2.5 text-left text-xs text-sidebar-foreground/80 outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        indented ? "ps-10" : "ps-4",
        props.byPriority && "font-medium text-sidebar-muted-foreground",
        props.isActive && "bg-sidebar-row-active text-sidebar-foreground",
      )}
    >
      <span
        aria-hidden
        className="relative w-3.5 shrink-0 self-stretch text-sidebar-foreground opacity-25"
      >
        <span className="absolute start-0 top-0 h-1/2 w-2.5 rounded-es-md border-s border-b border-current" />
        {last ? null : (
          <span
            className={cn(
              "absolute start-0 border-s border-current",
              props.byPriority ? "top-0 -bottom-px" : "top-1/2 bottom-0",
            )}
          />
        )}
      </span>
      <span className="relative min-w-0 flex-1 truncate" dir={direction}>
        {agent.title}
        {/* A font change can resize the text without resizing its available space. */}
        {props.byPriority && tooltip !== "idle" ? (
          <span
            aria-hidden
            ref={observeTitle}
            data-title={agent.title}
            className="invisible absolute start-0 top-0 w-max after:content-[attr(data-title)]"
          />
        ) : null}
      </span>
      {busy ? (
        <HaloWorkingStatusIcon
          className="size-3"
          color={haloModelAccentColor(agent.model, undefined)}
        />
      ) : status ? (
        <span
          className={cn("inline-flex shrink-0 items-center gap-1 font-medium", status.className)}
        >
          <TopStatusIcon
            icon={status.icon}
            className="size-3"
            workingColor={haloModelAccentColor(agent.model, undefined)}
          />
          {status.label}
        </span>
      ) : null}
    </button>
  );
  return (
    <li className="list-none" data-thread-selection-safe data-testid="halo-sidebar-agent">
      {props.byPriority ? (
        <Tooltip onOpenChange={(open) => setTooltip(open ? "measuring" : "idle")}>
          <TooltipTrigger render={button} />
          {tooltip === "visible" ? (
            <TooltipPopup side="right" dir={direction}>
              {agent.title}
            </TooltipPopup>
          ) : null}
        </Tooltip>
      ) : (
        button
      )}
    </li>
  );
}

function HaloSectionHeader({
  children,
  expanded,
  accessory,
  ...props
}: ComponentProps<"button"> & { expanded: boolean; accessory?: ReactNode }) {
  return (
    <button
      {...props}
      type="button"
      aria-expanded={expanded}
      className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm font-normal text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="truncate">{children}</span>
      <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0", !expanded && "-rotate-90")} />
      {accessory}
    </button>
  );
}

export function HaloSidebarChats(props: {
  readonly chats: HaloSidebarChatsModel;
  /** Draws a chat row with the sidebar's own actions; `folderRow` marks one inside a folder. */
  readonly renderThread: (
    thread: EnvironmentThreadShell,
    folderRow?: string,
    navigationHeading?: string,
  ) => ReactNode;
  readonly routeThreadKey: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onToggleSnoozed: () => void;
  readonly scopedKey: string | undefined;
  readonly onScope: (keys: readonly string[]) => void;
  readonly onNewThreadInProject: (group: SidebarProjectSnapshot) => void;
  readonly onProjectContextMenu: ComponentProps<typeof SidebarProjectFolderHeader>["onContextMenu"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const { chats, scopedKey, onScope } = props;
  const { byProject, toggleProject } = chats;
  // Shared stable handler so memo(SidebarProjectFolderHeader) does not re-render every folder
  // (and recreate every folder title's ResizeObserver) on unrelated Sidebar re-renders.
  const handleToggleProject = useStableCallback((group: SidebarProjectSnapshot) => {
    if (byProject) toggleProject(group.projectKey);
    else onScope(scopedKey === group.projectKey ? [] : [group.projectKey]);
  });
  const sectionLabels = {
    pinned: gt({ context: "sidebar section" })`Pinned`,
    projects: gt`Projects`,
    standalone: gt`Standalone chats`,
    priority: gt`Priority`,
    automations: gt`Automations`,
  };
  const dateLabel = (bucket: HaloDateBucket) => {
    switch (bucket.kind) {
      case "today":
        return gt`Today`;
      case "yesterday":
        return gt`Yesterday`;
      case "week":
        return gt`Previous 7 days`;
      case "month":
        return gt`Previous 30 days`;
      case "older":
        return gt({ context: "date heading for older chats" })`Older`;
      case "calendar":
        return formatCalendarBucketLabel(
          locale,
          bucket.year,
          bucket.month,
          bucket.year === chats.year,
        );
    }
  };
  const showMoreLabel = (count: number) =>
    gt`${plural(
      { count },
      { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` },
    )}`;
  const folderRowOf = (projectKey: string | null) =>
    projectKey === null ? undefined : sidebarFolderRowId(projectKey);

  return chats.rows.map((row) => {
    switch (row.type) {
      case "thread":
        return props.renderThread(row.thread, folderRowOf(row.projectKey), row.parentRow);
      case "agent":
        return (
          <AgentRow
            key={row.key}
            row={row}
            byPriority={chats.byPriority}
            isActive={props.routeThreadKey === row.agent.key}
            onOpenThread={props.onOpenThread}
          />
        );
      case "section":
        return (
          <li
            key={row.key}
            data-thread-selection-safe
            data-testid={`halo-sidebar-section-${row.section}`}
            className="mt-2 list-none first:mt-0"
          >
            {row.expanded === null ? (
              <div className="flex h-8 items-center px-2.5 text-sm font-normal text-sidebar-muted-foreground">
                {sectionLabels[row.section]}
              </div>
            ) : (
              <HaloSectionHeader
                data-sidebar-row={row.key}
                expanded={row.expanded}
                onClick={() => chats.toggleSection(row.key)}
              >
                {sectionLabels[row.section]}
              </HaloSectionHeader>
            )}
          </li>
        );
      case "date":
        return (
          <li
            key={row.key}
            data-thread-selection-safe
            data-testid="halo-sidebar-date"
            className="mt-2 list-none first:mt-0"
          >
            <HaloSectionHeader
              data-sidebar-row={row.key}
              expanded={row.expanded}
              onClick={() => chats.toggleSection(row.key)}
            >
              {dateLabel(row.bucket)}
            </HaloSectionHeader>
          </li>
        );
      case "snoozed":
        return (
          <li key={row.key} data-thread-selection-safe className="mt-2 list-none">
            <HaloSectionHeader
              data-sidebar-row="shelf:snoozed"
              data-testid="sidebar-snoozed-shelf-toggle"
              expanded={row.expanded}
              onClick={props.onToggleSnoozed}
              accessory={<span className="font-normal tabular-nums">{row.count}</span>}
            >
              {gt({ context: "sidebar section" })`Snoozed`}
            </HaloSectionHeader>
          </li>
        );
      case "project": {
        const group = chats.groupByKey.get(row.projectKey);
        if (!group) return null;
        let hiddenThreads: ReadonlyArray<EnvironmentThreadShell> = NO_THREADS;
        if (!row.expanded) {
          const routeKey = chats.routeRowThreadKey;
          hiddenThreads =
            routeKey !== null && row.chats.some((thread) => haloThreadKey(thread) === routeKey)
              ? row.chats.filter((thread) => haloThreadKey(thread) !== routeKey)
              : row.chats;
        }
        return (
          <SidebarProjectFolderHeader
            key={row.key}
            group={group}
            collapsed={!row.expanded}
            hiddenThreads={hiddenThreads}
            scoped={chats.byProject ? undefined : props.scopedKey === group.projectKey}
            hidePinnedIcon
            onDragProject={undefined}
            draggedProject={undefined}
            onDropProject={NOOP_DROP_PROJECT}
            onToggle={handleToggleProject}
            onNewThread={props.onNewThreadInProject}
            onContextMenu={props.onProjectContextMenu}
          />
        );
      }
      case "project-empty":
        return (
          <li
            key={row.key}
            data-thread-selection-safe
            className="flex h-8 list-none items-center ps-9 text-sm text-sidebar-muted-foreground"
          >
            {gt`No chats yet`}
          </li>
        );
      case "automation-empty":
        return (
          <li key={row.key} className="px-2.5 py-1 text-sm text-sidebar-muted-foreground">
            {gt`No automation runs yet`}
          </li>
        );
      case "show-more":
        return (
          <li key={row.key} data-thread-selection-safe className="list-none">
            <button
              type="button"
              data-sidebar-row={row.key}
              data-sidebar-parent={row.parentRow ?? folderRowOf(row.projectKey)}
              onClick={() => chats.toggleShowAll(row.groupKey)}
              className={cn(MORE_ROW_CLASS_NAME, row.projectKey !== null && "ps-9")}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-4 shrink-0", row.showingAll && "rotate-180")}
              />
              {row.showingAll ? gt`Show less` : showMoreLabel(row.hiddenCount)}
            </button>
          </li>
        );
      case "history":
        return (
          <li key={row.key} data-thread-selection-safe className="list-none">
            <button
              type="button"
              data-testid="halo-sidebar-history"
              data-sidebar-row={row.projectKey === null ? "shelf:settled" : row.key}
              data-sidebar-parent={folderRowOf(row.projectKey)}
              aria-expanded={row.expanded}
              onClick={() => chats.toggleHistory(row.scopeKey)}
              className={cn(MORE_ROW_CLASS_NAME, row.projectKey !== null && "ps-9")}
            >
              <HistoryIcon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{gt`History`}</span>
              {row.count === null ? null : (
                <span className="text-xs tabular-nums">{row.count}</span>
              )}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0 transition-transform",
                  !row.expanded && "-rotate-90",
                )}
              />
            </button>
          </li>
        );
      case "history-more":
        return (
          <li key={row.key} data-thread-selection-safe className="list-none">
            <button
              type="button"
              data-sidebar-row={row.key}
              data-sidebar-parent={row.parentRow}
              aria-disabled={row.state === "loading"}
              onClick={
                row.parentRow === HALO_AUTOMATIONS_SECTION_KEY
                  ? chats.showMoreAutomations
                  : chats.showMoreHistory
              }
              className={cn(MORE_ROW_CLASS_NAME, row.projectKey !== null && "ps-9")}
            >
              <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
              {row.state === "loading"
                ? gt`Loading`
                : row.state === "failed"
                  ? gt`Could not load older threads. Retry`
                  : row.hiddenCount === null
                    ? gt`Show more`
                    : showMoreLabel(Math.min(row.hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT))}
            </button>
          </li>
        );
    }
  });
}

const ORGANIZATION_ICONS = {
  priority: BellIcon,
  project: FolderIcon,
  chronological: HistoryIcon,
} as const;

/** Chooses how the sidebar organizes chats. */
export function HaloSidebarOrganizationMenu() {
  const gt = useGT();
  const { organization, setOrganization } = useHaloSidebarPreferences();
  const titles: Record<HaloSidebarOrganization, string> = {
    priority: gt`Priority`,
    project: gt`By project`,
    chronological: gt`Chronological list`,
  };
  return (
    <Menu>
      <MenuTrigger render={<SidebarHeaderIconButton label={gt`Organize chats`} />}>
        <ListFilterIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup
          value={organization}
          onValueChange={(value) => setOrganization(value as HaloSidebarOrganization)}
        >
          {(["priority", "project", "chronological"] as const).map((mode) => {
            const Icon = ORGANIZATION_ICONS[mode];
            return (
              <MenuRadioItem key={mode} value={mode} closeOnClick>
                <span className="flex items-center gap-2">
                  <Icon aria-hidden />
                  {titles[mode]}
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
