import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListThreadRow,
} from "@t3tools/client-runtime/state/thread-list";
import { unloadedOlderSettledCount } from "@t3tools/client-runtime/state/threads";
import { useMemo, useState } from "react";

import { scopedProjectKey } from "../../lib/scopedEntities";
import {
  showMoreOlderSettled,
  useOlderSettledShelf,
  useOlderSettledShelfGrowth,
} from "../../state/olderSettledShelf";
import type { HomeProjectScope } from "../home/homeThreadList";
import { isDrawerHistoryThread, type DrawerHistory } from "./drawer-project-items";
import type { ThreadListRowItem } from "./threadList";

export function useDrawerHistory(input: {
  readonly visible: boolean;
  readonly scopes: readonly HomeProjectScope[];
  readonly expandedProjects: ReadonlySet<string>;
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly items: readonly ThreadListRowItem[];
  readonly catalog: ReturnType<typeof useOlderSettledShelf>["environments"];
}) {
  const [open, setOpen] = useState<{ readonly key: string; readonly limit: number } | null>(null);
  const active = input.scopes.find(
    (scope) =>
      scope.key === open?.key &&
      (scope.representative.isScratch || input.expandedProjects.has(scope.key)),
  );
  const environmentIds = useMemo(
    () => [...input.settlementEnvironmentIds],
    [input.settlementEnvironmentIds],
  );
  const scopes = useMemo(
    () =>
      active ? resolveOlderSettledScopes({ environmentIds, projectRefs: active.projectRefs }) : [],
    [active, environmentIds],
  );
  const shelf = useOlderSettledShelf({
    scopes,
    expanded: input.visible && active !== undefined,
    visibleCount: open?.limit ?? 0,
  });

  const scopeByProject = useMemo(
    () =>
      new Map(
        input.scopes.flatMap((scope) =>
          scope.projectRefs.map(
            (ref) => [scopedProjectKey(ref.environmentId, ref.projectId), scope.key] as const,
          ),
        ),
      ),
    [input.scopes],
  );
  const localRows = useMemo(() => {
    const map = new Map<string, ThreadListThreadRow[]>();
    if (scopeByProject.size === 0) return map;
    for (const item of input.items) {
      if (item.type !== "list-thread" || !isDrawerHistoryThread(item)) continue;
      const { environmentId, projectId } = item.item.thread;
      const key = scopeByProject.get(scopedProjectKey(environmentId, projectId));
      if (key === undefined) continue;
      const rows = map.get(key) ?? [];
      rows.push(item);
      map.set(key, rows);
    }
    return map;
  }, [input.items, scopeByProject]);
  const threadsByScope = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell[]>();
    if (scopeByProject.size === 0) return map;
    for (const thread of input.threads) {
      const key = scopeByProject.get(scopedProjectKey(thread.environmentId, thread.projectId));
      if (key === undefined) continue;
      const threads = map.get(key) ?? [];
      threads.push(thread);
      map.set(key, threads);
    }
    return map;
  }, [input.threads, scopeByProject]);
  const counts = useMemo(
    () =>
      new Map(
        input.scopes.map((scope) => [
          scope.key,
          (localRows.get(scope.key)?.length ?? 0) +
            unloadedOlderSettledCount({
              olderSettled: (id) => input.catalog.get(id)?.older ?? null,
              scopes: resolveOlderSettledScopes({
                environmentIds,
                projectRefs: scope.projectRefs,
              }),
              threads: threadsByScope.get(scope.key) ?? [],
            }),
        ]),
      ),
    [input.scopes, localRows, input.catalog, environmentIds, threadsByScope],
  );
  const listed = useMemo(
    () =>
      active
        ? (localRows.get(active.key) ?? []).filter((item) => shelf.isListed(item.item.thread))
        : [],
    [active, localRows, shelf],
  );
  const listedThreads = useMemo(() => listed.map((item) => item.item.thread), [listed]);
  const olderSettledFailed = useOlderSettledShelfGrowth(shelf, listedThreads);
  const history = useMemo<DrawerHistory>(
    () => ({
      counts,
      expandedKey: active?.key ?? null,
      rows: listed.slice(0, open?.limit ?? 0),
      state: shelf.loading ? "loading" : shelf.failed ? "failed" : undefined,
    }),
    [counts, active?.key, listed, open?.limit, shelf.loading, shelf.failed],
  );
  return {
    history,
    toggle: (key: string) =>
      setOpen((current) =>
        current?.key === key ? null : { key, limit: THREAD_LIST_SETTLED_INITIAL_COUNT },
      ),
    close: (key: string) => setOpen((current) => (current?.key === key ? null : current)),
    showMore: () =>
      showMoreOlderSettled(shelf, olderSettledFailed, () =>
        setOpen(
          (current) =>
            current && {
              ...current,
              limit: current.limit + THREAD_LIST_SETTLED_PAGE_COUNT,
            },
        ),
      ),
  };
}
