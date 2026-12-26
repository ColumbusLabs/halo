// Finished chats under each project (or all of them in the dated views), one History open at a
// time, paging older ones from the server. Mobile's `use-drawer-history.ts` on web's shelf.
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  filterThreadListByAutomation,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { unloadedOlderSettledCount } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import {
  HALO_ALL_HISTORY_KEY,
  haloThreadKey,
  type HaloSidebarHistory,
  type HaloSidebarProject,
} from "./haloSidebarOrganization.halo";

const projectKeyOf = (thread: EnvironmentThreadShell) =>
  scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));

const EMPTY_SCOPES: ReturnType<typeof resolveOlderSettledScopes> = [];
const EMPTY_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];

function buildScopeKeyByProject(
  byProject: boolean,
  projects: ReadonlyArray<HaloSidebarProject>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!byProject) return map;
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i]!;
    for (let j = 0; j < project.projectRefs.length; j += 1) {
      map.set(scopedProjectKey(project.projectRefs[j]!), project.key);
    }
  }
  return map;
}

function buildHistoryScopeSummary(input: {
  readonly byProject: boolean;
  readonly projects: ReadonlyArray<HaloSidebarProject>;
  readonly scopeKeyByProject: ReadonlyMap<string, string>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledCount: number;
  readonly catalog: ReturnType<typeof useOlderSettledShelf>["environments"];
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const {
    byProject,
    projects,
    scopeKeyByProject,
    threads,
    settledThreads,
    settledCount,
    catalog,
    environmentIds,
  } = input;
  const scopeKeyOf = (thread: EnvironmentThreadShell) =>
    byProject ? scopeKeyByProject.get(projectKeyOf(thread)) : HALO_ALL_HISTORY_KEY;

  const settledByScope = new Map<string, EnvironmentThreadShell[]>();
  for (let i = 0; i < settledThreads.length; i += 1) {
    const thread = settledThreads[i]!;
    const key = scopeKeyOf(thread);
    if (key === undefined) continue;
    const scoped = settledByScope.get(key);
    if (scoped !== undefined) scoped.push(thread);
    else settledByScope.set(key, [thread]);
  }

  const counts = new Map<string, number>();
  const unknownCounts = new Set<string>();
  if (byProject) {
    const threadsByScope = new Map<string, EnvironmentThreadShell[]>();
    for (let i = 0; i < threads.length; i += 1) {
      const thread = threads[i]!;
      const key = scopeKeyOf(thread);
      if (key === undefined) continue;
      const scoped = threadsByScope.get(key);
      if (scoped !== undefined) scoped.push(thread);
      else threadsByScope.set(key, [thread]);
    }
    const olderOf = (environmentId: EnvironmentId) => catalog.get(environmentId)?.older ?? null;
    for (let i = 0; i < projects.length; i += 1) {
      const project = projects[i]!;
      const unloaded = unloadedOlderSettledCount({
        olderSettled: olderOf,
        scopes: resolveOlderSettledScopes({ environmentIds, projectRefs: project.projectRefs }),
        threads: threadsByScope.get(project.key) ?? EMPTY_THREADS,
      });
      const localCount = filterThreadListByAutomation(
        settledByScope.get(project.key) ?? EMPTY_THREADS,
        false,
      ).length;
      counts.set(project.key, localCount + unloaded);
      if (unloaded > 0) unknownCounts.add(project.key);
    }
  } else {
    const unloaded = settledCount - settledThreads.length;
    const localCount = filterThreadListByAutomation(
      settledByScope.get(HALO_ALL_HISTORY_KEY) ?? EMPTY_THREADS,
      false,
    ).length;
    counts.set(HALO_ALL_HISTORY_KEY, localCount + unloaded);
    if (unloaded > 0) unknownCounts.add(HALO_ALL_HISTORY_KEY);
  }

  return { settledByScope, counts, unknownCounts };
}

/**
 * Positional parameters avoid allocating a fresh options object in `useHaloSidebarChats`, which
 * would otherwise alias all captured inputs across the hook call and disable React Compiler
 * memoization for `projects`, `mainRows`, `rows`, and `groupByKey`.
 */
export function useHaloSidebarHistory(
  /** The project view keeps one History per project; the dated views keep one for all. */
  byProject: boolean,
  projects: ReadonlyArray<HaloSidebarProject>,
  expandedProjects: ReadonlySet<string>,
  /** The sidebar's project filter, for the History of all chats. */
  scopedProjectKeys: ReadonlySet<string> | null,
  environmentIds: ReadonlyArray<EnvironmentId>,
  /** Every listed chat, finished or not. */
  threads: ReadonlyArray<EnvironmentThreadShell>,
  /** Finished chats, newest first. */
  settledThreads: ReadonlyArray<EnvironmentThreadShell>,
  /** Finished chats of the whole filter, loaded or not. */
  settledCount: number,
  catalog: ReturnType<typeof useOlderSettledShelf>["environments"],
  routeThreadKey: string | null,
) {
  const [open, setOpen] = useState<{ readonly key: string; readonly limit: number } | null>(null);

  const scopeKeyByProject = buildScopeKeyByProject(byProject, projects);
  const { settledByScope, counts, unknownCounts } = buildHistoryScopeSummary({
    byProject,
    projects,
    scopeKeyByProject,
    threads,
    settledThreads,
    settledCount,
    catalog,
    environmentIds,
  });

  const openKey = open?.key ?? null;
  const openLimit = open?.limit ?? 0;

  const activeProject =
    byProject && openKey !== null
      ? projects.find(
          (project) =>
            project.key === openKey && (project.standalone || expandedProjects.has(project.key)),
        )
      : undefined;
  const activeKey = byProject
    ? (activeProject?.key ?? null)
    : openKey === HALO_ALL_HISTORY_KEY
      ? HALO_ALL_HISTORY_KEY
      : null;

  const shelfScopes =
    activeKey === null
      ? EMPTY_SCOPES
      : activeProject
        ? resolveOlderSettledScopes({ environmentIds, projectRefs: activeProject.projectRefs })
        : resolveOlderSettledScopes({ environmentIds, scopedProjectKeys });

  const shelf = useOlderSettledShelf({
    scopes: shelfScopes,
    expanded: activeKey !== null,
    visibleCount: openLimit,
  });
  const listed =
    activeKey === null
      ? EMPTY_THREADS
      : (settledByScope.get(activeKey) ?? EMPTY_THREADS).filter(shelf.isListed);
  useOlderSettledShelfGrowth(shelf, listed);

  const routeThread =
    routeThreadKey === null
      ? undefined
      : settledThreads.find(
          (thread) =>
            thread.source.automationThread !== true && haloThreadKey(thread) === routeThreadKey,
        );
  const routeScopeKey =
    routeThread === undefined
      ? undefined
      : byProject
        ? scopeKeyByProject.get(projectKeyOf(routeThread))
        : HALO_ALL_HISTORY_KEY;
  const openChat =
    routeThread === undefined || routeScopeKey === undefined
      ? null
      : { key: routeScopeKey, thread: routeThread };

  const rows =
    activeKey === null
      ? EMPTY_THREADS
      : filterThreadListByAutomation(listed, false).slice(0, openLimit);

  const shelfState: HaloSidebarHistory["state"] = shelf.loading
    ? "loading"
    : shelf.failed
      ? "failed"
      : undefined;

  const history: HaloSidebarHistory = {
    counts,
    unknownCounts,
    expandedKey: activeKey,
    rows,
    state: shelfState,
    openChat,
  };

  const toggle = (key: string) =>
    setOpen((current) =>
      current?.key === key ? null : { key, limit: THREAD_LIST_SETTLED_INITIAL_COUNT },
    );
  const close = (key: string) => setOpen((current) => (current?.key === key ? null : current));
  const showMore = () => {
    if (shelf.loading) return;
    shelf.retry();
    // A failed page was already counted when it was first asked for.
    if (shelf.failed) return;
    setOpen(
      (current) => current && { ...current, limit: current.limit + THREAD_LIST_SETTLED_PAGE_COUNT },
    );
  };

  return { history, toggle, close, showMore };
}
