import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { copySorted } from "@t3tools/shared/Array";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";

function orderKey(subagent: OrchestrationV2Subagent): number {
  return DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
}

/** Every subagent the chat ran: the thread's full history, refreshed by the live snapshot. */
function mergeThreadAgentRoster(
  live: ReadonlyArray<OrchestrationV2Subagent>,
  history: {
    readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>;
    readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  } | null,
): ReadonlyArray<OrchestrationV2Subagent> {
  if (history === null) return live;
  const rolledBackRunIds = new Set(
    history.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const byId = new Map(history.subagents.map((subagent) => [subagent.id, subagent]));
  for (const subagent of live) byId.set(subagent.id, subagent);
  return copySorted(
    [...byId.values()].filter(
      (subagent) => subagent.runId === null || !rolledBackRunIds.has(subagent.runId),
    ),
    (left, right) => orderKey(left) - orderKey(right) || left.id.localeCompare(right.id),
  );
}

type ThreadAgentSource = Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;

/** The live snapshot's runs and subagents widened with the thread's full history, live records winning. */
function mergeThreadAgentSource(
  live: ThreadAgentSource | null,
  history: ThreadAgentSource | null,
): ThreadAgentSource | null {
  if (history === null) return live;
  const runsById = new Map(history.runs.map((run) => [run.id, run]));
  for (const run of live?.runs ?? []) runsById.set(run.id, run);
  const runs = [...runsById.values()];
  return {
    runs,
    subagents: [
      ...mergeThreadAgentRoster(live?.subagents ?? [], { runs, subagents: history.subagents }),
    ],
  };
}

// The live snapshot keeps only recent subagents; this unwindowed slice holds every one the thread ran.
// Mounted only while the Subagents panel shows All, so each open reads fresh records.
const threadAgentHistoryQueryAtom = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:orchestration:halo-thread-agent-history",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

function useThreadAgentHistory(
  target: ScopedThreadRef | null,
  liveKey: string,
): ThreadAgentSource | null {
  const query = useEnvironmentQuery(
    target === null
      ? null
      : threadAgentHistoryQueryAtom({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, fields: ["runs", "subagents"] },
        }),
  );
  const { refresh } = query;
  const seenLiveKey = useRef(liveKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an earlier turn's agent that settles leaves the live list, so the fetched copy must be re-read or it stays running
  useEffect(() => {
    if (seenLiveKey.current === liveKey) return;
    seenLiveKey.current = liveKey;
    if (target !== null) refresh();
  }, [liveKey, refresh, target]);
  return query.data === null ? null : { runs: query.data.runs, subagents: query.data.subagents };
}

/**
 * When `filter === "all"`, widens the live thread projection with historical subagents and runs
 * so completed agents from earlier turns remain visible in the Subagents panel.
 */
export function useHaloThreadAgentProjection<T extends ThreadAgentSource>(
  target: ScopedThreadRef,
  filter: "active" | "all",
  live: T | null,
): T | null {
  const liveKey = (live?.subagents ?? [])
    .map((subagent) => `${subagent.id}:${subagent.status}`)
    .join();
  const history = useThreadAgentHistory(filter === "all" ? target : null, liveKey);
  if (filter !== "all" || history === null) return live;
  const merged = mergeThreadAgentSource(live, history);
  if (live === null || merged === null) return live;
  return {
    ...live,
    runs: merged.runs,
    subagents: merged.subagents,
  };
}
