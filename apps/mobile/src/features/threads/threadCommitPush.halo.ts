import type { VcsStatusResult } from "@t3tools/contracts/git";

type Checkout = Pick<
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

export function threadCommitPush(input: {
  readonly status: Checkout | null;
  readonly completedAt: string | null;
  readonly busy: boolean;
  readonly canWrite: boolean;
}) {
  const { status } = input;
  if (
    !input.completedAt ||
    input.busy ||
    !input.canWrite ||
    !status?.isRepo ||
    !status.refName ||
    status.behindCount > 0 ||
    (!status.hasUpstream && !status.hasPrimaryRemote)
  )
    return null;
  // A previous turn's checkpoint can still show a diff after everything was pushed.
  if (!status.hasWorkingTreeChanges && status.aheadCount === 0) return null;
  return {
    action: status.hasWorkingTreeChanges ? "commit_push" : "push",
    expectedBranch: status.refName,
    confirm: status.isDefaultRef,
  } as const;
}
