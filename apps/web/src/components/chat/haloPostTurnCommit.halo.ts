import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import type * as DateTime from "effect/DateTime";

export type HaloPostTurnCommitTimestamp = DateTime.Utc | string;

export type HaloPostTurnCommitCheckout = Pick<
  VcsStatusResult,
  | "isRepo"
  | "refName"
  | "hasPrimaryRemote"
  | "hasUpstream"
  | "behindCount"
  | "aheadCount"
  | "hasWorkingTreeChanges"
  | "isDefaultRef"
>;

export interface HaloPostTurnCommitState {
  readonly action: "commit_push" | "push";
  readonly expectedBranch: string;
  readonly confirm: boolean;
  readonly aheadCount: number;
  readonly hasWorkingTreeChanges: boolean;
}

/** Timestamp of the latest completed run once the thread has no active or queued runs. */
export function latestCompletedRunAt(
  runs: ReadonlyArray<{
    readonly status: OrchestrationV2Run["status"];
    readonly completedAt: HaloPostTurnCommitTimestamp | null;
  }>,
): HaloPostTurnCommitTimestamp | null {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (!run) continue;
    if (run.status === "running" || run.status === "queued") return null;
    if (run.completedAt) return run.completedAt;
  }
  return null;
}

/**
 * Mirrors mobile's `threadCommitPush`: offers a direct "Commit & push" or "Push" action once a
 * turn settles with local changes or ahead commits, never forcing PR creation on feature branches
 * and requiring confirmation on the default branch.
 */
export function haloPostTurnCommit(input: {
  readonly status: Partial<HaloPostTurnCommitCheckout> | null;
  readonly completedAt: HaloPostTurnCommitTimestamp | null;
  readonly busy: boolean;
  readonly canWrite: boolean;
}): HaloPostTurnCommitState | null {
  const { status } = input;
  const behindCount = status?.behindCount ?? 0;
  const aheadCount = status?.aheadCount ?? 0;
  const hasWorkingTreeChanges = status?.hasWorkingTreeChanges === true;
  if (
    !input.completedAt ||
    input.busy ||
    !input.canWrite ||
    !status?.isRepo ||
    !status.refName ||
    behindCount > 0 ||
    (!status.hasUpstream && !status.hasPrimaryRemote)
  ) {
    return null;
  }
  if (!hasWorkingTreeChanges && aheadCount === 0) return null;
  return {
    action: hasWorkingTreeChanges ? "commit_push" : "push",
    expectedBranch: status.refName,
    confirm: status.isDefaultRef === true,
    aheadCount,
    hasWorkingTreeChanges,
  };
}

export function sameCommitTarget(
  previous: HaloPostTurnCommitState,
  current: HaloPostTurnCommitState | null,
): boolean {
  return (
    current !== null &&
    previous.expectedBranch === current.expectedBranch &&
    previous.action === current.action &&
    previous.confirm === current.confirm &&
    previous.aheadCount === current.aheadCount
  );
}
