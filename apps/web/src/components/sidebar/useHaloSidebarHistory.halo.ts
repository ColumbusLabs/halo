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

export function useHaloSidebarHistory(input: {
  /** The project view keeps one History per project; the dated views keep one for all. */
  readonly byProject: boolean;
  readonly projects: ReadonlyArray<HaloSidebarProject>;
  readonly expandedProjects: ReadonlySet<string>;
  /** The sidebar's project filter, for the History of all chats. */
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /** Every listed chat, finished or not. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Finished chats, newest first. */
  readonly settledThreads: ReadonlyArray<EnvironmentThreadShell>;
  /** Finished chats of the whole filter, loaded or not. */
  readonly settledCount: number;
  readonly catalog: ReturnType<typeof useOlderSettledShelf>["environments"];
  readonly routeThreadKey: string | null;
}) {
  const { byProject, projects, threads, settledThreads, environmentIds, scopedProjectKeys } = input;
  const [open, setOpen] = useState<{ readonly key: string; readonly limit: number } | null>(null);

  const scopeKeyByProject = new Map(
    byProject
      ? projects.flatMap((project) =>
          project.projectRefs.map((ref) => [scopedProjectKey(ref), project.key] as const),
        )
      : [],
  );
  const scopeKeyOf = (thread: EnvironmentThreadShell) =>
    byProject ? scopeKeyByProject.get(projectKeyOf(thread)) : HALO_ALL_HISTORY_KEY;

  const settledByScope = new Map<string, EnvironmentThreadShell[]>();
  for (const thread of settledThreads) {
    const key = scopeKeyOf(thread);
    if (key === undefined) continue;
    const scoped = settledByScope.get(key) ?? [];
    scoped.push(thread);
    settledByScope.set(key, scoped);
  }
  const threadsByScope = new Map<string, EnvironmentThreadShell[]>();
  for (const thread of byProject ? threads : []) {
    const key = scopeKeyOf(thread);
    if (key === undefined) continue;
    const scoped = threadsByScope.get(key) ?? [];
    scoped.push(thread);
    threadsByScope.set(key, scoped);
  }

  const olderScopesOf = (project: HaloSidebarProject) =>
    resolveOlderSettledScopes({ environmentIds, projectRefs: project.projectRefs });
  const unloadedByScope = byProject
    ? new Map(
        projects.map((project) => [
          project.key,
          unloadedOlderSettledCount({
            olderSettled: (environmentId) => input.catalog.get(environmentId)?.older ?? null,
            scopes: olderScopesOf(project),
            threads: threadsByScope.get(project.key) ?? [],
          }),
        ]),
      )
    : new Map([[HALO_ALL_HISTORY_KEY, input.settledCount - settledThreads.length]]);
  const counts = new Map(
    [...unloadedByScope].map(([key, unloaded]) => [
      key,
      filterThreadListByAutomation(settledByScope.get(key) ?? [], false).length + unloaded,
    ]),
  );

  const activeProject = byProject
    ? projects.find(
        (project) =>
          project.key === open?.key &&
          (project.standalone || input.expandedProjects.has(project.key)),
      )
    : undefined;
  const activeKey = byProject
    ? (activeProject?.key ?? null)
    : open?.key === HALO_ALL_HISTORY_KEY
      ? HALO_ALL_HISTORY_KEY
      : null;
  const shelf = useOlderSettledShelf({
    scopes:
      activeKey === null
        ? []
        : activeProject
          ? olderScopesOf(activeProject)
          : resolveOlderSettledScopes({ environmentIds, scopedProjectKeys }),
    expanded: activeKey !== null,
    visibleCount: open?.limit ?? 0,
  });
  const listed =
    activeKey === null ? [] : (settledByScope.get(activeKey) ?? []).filter(shelf.isListed);
  useOlderSettledShelfGrowth(shelf, listed);

  const routeThread =
    input.routeThreadKey === null
      ? undefined
      : settledThreads.find(
          (thread) =>
            thread.source.automationThread !== true &&
            haloThreadKey(thread) === input.routeThreadKey,
        );
  const routeScopeKey = routeThread === undefined ? undefined : scopeKeyOf(routeThread);
  const history: HaloSidebarHistory = {
    counts,
    unknownCounts: new Set(
      [...unloadedByScope].filter(([, unloaded]) => unloaded > 0).map(([key]) => key),
    ),
    expandedKey: activeKey,
    rows: filterThreadListByAutomation(listed, false).slice(0, open?.limit ?? 0),
    state: shelf.loading ? "loading" : shelf.failed ? "failed" : undefined,
    openChat:
      routeThread === undefined || routeScopeKey === undefined
        ? null
        : { key: routeScopeKey, thread: routeThread },
  };
  return {
    history,
    toggle: (key: string) =>
      setOpen((current) =>
        current?.key === key ? null : { key, limit: THREAD_LIST_SETTLED_INITIAL_COUNT },
      ),
    close: (key: string) => setOpen((current) => (current?.key === key ? null : current)),
    showMore: () => {
      if (shelf.loading) return;
      shelf.retry();
      // A failed page was already counted when it was first asked for.
      if (shelf.failed) return;
      setOpen(
        (current) =>
          current && { ...current, limit: current.limit + THREAD_LIST_SETTLED_PAGE_COUNT },
      );
    },
  };
}
