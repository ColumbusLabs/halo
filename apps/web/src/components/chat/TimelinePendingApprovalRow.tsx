import { memo } from "react";
import { type PendingApproval } from "../../session-logic";
import { HaloPendingApprovalCard } from "./HaloPendingApprovalCard.halo";

/** A pending approval as one card: what is asked, the request itself, then the answers. */
export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  return <HaloPendingApprovalCard approval={approval} />;
});
