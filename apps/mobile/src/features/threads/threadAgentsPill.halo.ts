// The composer's agents pill. Upstream dropped it because its feed adds an agents row; Halo's feed
// has no such row, so the pill stays the live count and the way into the agents sheet.
import {
  isActiveSubagentStatus,
  isSettledSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { selectLatestSubagentsByChildThread } from "@t3tools/client-runtime/state/thread-relationships";
import {
  isPreferredRemoteSubagent,
  normalizeSubagentStatus,
} from "@t3tools/client-runtime/state/thread-subagents";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { copySorted } from "@t3tools/shared/Array";
import { deriveWorkflowAgentCounts } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { mSource, msg, part, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

type Projection = OrchestrationV2ThreadProjection;
type Subagent = OrchestrationV2Subagent;
type RunId = Projection["runs"][number]["id"];

export interface ThreadTurnSubagents {
  readonly runId: RunId | null;
  readonly turnActive: boolean;
  /** No later turn has run since these agents' turn. */
  readonly latestTurn: boolean;
  readonly subagents: ReadonlyArray<Subagent>;
  /** A workflow counts as its agents here and below, as it does in the agents sheet. */
  readonly totalCount: number;
  readonly liveCount: number;
  readonly settledCount: number;
}

export interface SubagentPillSegment {
  readonly label: string;
  readonly accessibilityLabel: string;
  /** Agents running now. The label counts finished ones when this is 0. */
  readonly liveCount: number;
}

function orderKey(subagent: Subagent): number {
  return DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
}

function deduplicateSubagentsByThread(subagents: ReadonlyArray<Subagent>): ReadonlyArray<Subagent> {
  const latestByChildThread = selectLatestSubagentsByChildThread(subagents);
  const latestByRemoteKey = new Map<string, Subagent>();
  const threadless: Subagent[] = [];
  for (const subagent of subagents) {
    if (subagent.childThreadId !== null) continue;
    if (subagent.remoteChild !== undefined) {
      const key = `${subagent.remoteChild.environmentId}:${subagent.remoteChild.threadId}`;
      const existing = latestByRemoteKey.get(key);
      if (existing === undefined || isPreferredRemoteSubagent(subagent, existing)) {
        latestByRemoteKey.set(key, subagent);
      }
      continue;
    }
    threadless.push(subagent);
  }
  return [...latestByChildThread.values(), ...latestByRemoteKey.values(), ...threadless];
}

/** An excluded child was archived or deleted, unless its shell returned or it works again. */
function isGoneChildSubagent(
  subagent: Subagent,
  excludedChildIds: ReadonlySet<ThreadId>,
  shellIds: ReadonlySet<ThreadId>,
): boolean {
  return (
    subagent.childThreadId !== null &&
    excludedChildIds.has(subagent.childThreadId) &&
    !shellIds.has(subagent.childThreadId) &&
    !isOrchestrationV2WorkActive(normalizeSubagentStatus(subagent.status))
  );
}

export function deriveThreadTurnSubagents(
  projection: Pick<Projection, "runs" | "subagents">,
  family?: {
    readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly excludedChildIds?: ReadonlySet<ThreadId> | null;
  },
): ThreadTurnSubagents | null {
  const rolledBackRunIds = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const excludedChildIds = family?.excludedChildIds ?? null;
  const shellIds = new Set(
    excludedChildIds === null ? [] : family?.shells.map((shell) => shell.id),
  );
  const eligible = projection.subagents.filter(
    (subagent) =>
      (subagent.runId === null || !rolledBackRunIds.has(subagent.runId)) &&
      (excludedChildIds === null || !isGoneChildSubagent(subagent, excludedChildIds, shellIds)),
  );
  const [first] = eligible;
  if (first === undefined) return null;
  const activeRun = resolveActiveThreadRun(projection);
  const latestUpdated = eligible.reduce(
    (latest, subagent) =>
      DateTime.toEpochMillis(subagent.updatedAt) > DateTime.toEpochMillis(latest.updatedAt)
        ? subagent
        : latest,
    first,
  );
  // Ordinal, not array position: a reordered queue can leave the projection's runs out of order.
  // Queued and never-started runs have not replaced anything yet.
  const latestStartedRun = projection.runs.reduce<Projection["runs"][number] | null>(
    (latest, run) =>
      run.startedAt !== null &&
      !rolledBackRunIds.has(run.id) &&
      (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );
  const latestStartedRunHasAgents =
    latestStartedRun !== null &&
    eligible.some((subagent) => subagent.runId === latestStartedRun.id);
  const runId =
    activeRun?.id ?? (latestStartedRunHasAgents ? latestStartedRun.id : latestUpdated.runId);
  const subagents = copySorted(
    deduplicateSubagentsByThread(
      eligible.filter(
        (subagent) =>
          subagent.runId === runId ||
          isActiveSubagentStatus(subagent.status) ||
          subagent.workflow !== undefined,
      ),
    ),
    (left, right) => orderKey(left) - orderKey(right) || left.id.localeCompare(right.id),
  );
  if (subagents.length === 0) return null;

  const workflowAgents = deriveWorkflowAgentCounts(subagents);
  let totalCount = 0;
  let liveCount = 0;
  let settledCount = 0;
  for (const subagent of subagents) {
    const agents = workflowAgents.get(subagent.id) ?? { live: 1, total: 1 };
    totalCount += agents.total;
    if (isActiveSubagentStatus(subagent.status)) liveCount += agents.live;
    else if (isSettledSubagent(subagent)) settledCount += agents.total;
  }
  return {
    runId,
    turnActive: activeRun !== null,
    latestTurn: runId === null || latestStartedRun === null || runId === latestStartedRun.id,
    subagents,
    totalCount,
    liveCount,
    settledCount,
  };
}

export function resolveSubagentPillSegment(
  turn: ThreadTurnSubagents | null,
  resolve: MessageResolver = mSource,
): SubagentPillSegment | null {
  if (turn === null) return null;
  // Finished agents stay reachable until a later turn replaces them; workflows always stay reachable.
  if (
    !turn.turnActive &&
    !turn.latestTurn &&
    turn.liveCount === 0 &&
    !turn.subagents.some((subagent) => subagent.workflow !== undefined)
  ) {
    return null;
  }
  const total = turn.totalCount;
  if (turn.liveCount > 0) {
    return {
      label: `${turn.liveCount}/${total}`,
      accessibilityLabel: resolve(
        msg`${plural(
          { total },
          {
            one: part`${{ live: turn.liveCount }} of ${{ total }} agent working`,
            other: part`${{ live: turn.liveCount }} of ${{ total }} agents working`,
          },
        )}`,
      ),
      liveCount: turn.liveCount,
    };
  }
  return {
    label: resolve(msg`${{ count: turn.settledCount }} done`),
    accessibilityLabel: resolve(
      msg`${plural(
        { count: turn.settledCount },
        {
          one: part`${{ count: turn.settledCount }} agent done`,
          other: part`${{ count: turn.settledCount }} agents done`,
        },
      )}`,
    ),
    liveCount: 0,
  };
}

/** The pill counts every agent running in the thread; once none run it falls back to the turn's own. */
export function resolveThreadSubagentsPillSegment(
  liveCount: number,
  turn: ThreadTurnSubagents | null,
  resolve: MessageResolver = mSource,
): SubagentPillSegment | null {
  if (liveCount === 0) return resolveSubagentPillSegment(turn, resolve);
  const label = resolve(
    msg`${plural(
      { count: liveCount },
      {
        one: part`${{ count: liveCount }} active agent`,
        other: part`${{ count: liveCount }} active agents`,
      },
    )}`,
  );
  return { label, accessibilityLabel: label, liveCount };
}
