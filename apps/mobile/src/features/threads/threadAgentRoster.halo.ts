import type {
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { copySorted } from "@t3tools/shared/Array";
import * as DateTime from "effect/DateTime";

function orderKey(subagent: OrchestrationV2Subagent): number {
  return DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
}

/** Every subagent the chat ran: the thread's full history, refreshed by the live snapshot. */
export function mergeThreadAgentRoster(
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
export function mergeThreadAgentSource(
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
