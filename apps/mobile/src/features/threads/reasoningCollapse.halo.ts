import type { RunId } from "@t3tools/contracts/baseSchemas";

import type { ThreadFeedRow } from "./pending-thread-feed";

export const COLLAPSIBLE_REASONING_MIN_HEIGHT = 220;

export function isReasoningTallEnoughToCollapse(height: number): boolean {
  return height >= COLLAPSIBLE_REASONING_MIN_HEIGHT;
}

export type ExpandedReasoningCollapseTarget =
  | {
      readonly kind: "run-fold";
      readonly runId: RunId;
      readonly headerRowId: string;
      readonly nextRowId: string | null;
    }
  | {
      readonly kind: "work-group";
      readonly groupId: string;
      readonly headerRowId: string;
      readonly nextRowId: string | null;
    };

function isExpandedReasoningDetailRow(
  row: ThreadFeedRow | undefined,
): row is Extract<ThreadFeedRow, { readonly type: "activity-group" }> {
  return (
    row?.type === "activity-group" &&
    row.activities.length === 1 &&
    row.activities[0]?.groupedToolDetail === true &&
    row.activities[0]?.projectedItem.item.type === "reasoning"
  );
}

function isExpandedRunFoldDetailRow(row: ThreadFeedRow, foldActivityRunId: RunId): boolean {
  if (row.type === "activity-group") {
    return (
      row.id.startsWith("work-detail:") ||
      (row.activities[0]?.projectedItem.item.type === "subagent" && row.runId === foldActivityRunId)
    );
  }
  return row.type === "viewed-images" && row.id.startsWith("work-images:");
}

function isRunFoldDetailBacktrackCandidate(row: ThreadFeedRow): boolean {
  if (row.type === "activity-group") {
    return (
      row.id.startsWith("work-detail:") || row.activities[0]?.projectedItem.item.type === "subagent"
    );
  }
  return row.type === "viewed-images" && row.id.startsWith("work-images:");
}

/**
 * Resolves the enclosing expanded fold (`run-fold` or `work-toggle`) for an inline reasoning row
 * at tap time from the current feed data so rows stay accurate across live-to-settled transitions.
 */
export function resolveExpandedReasoningCollapseTarget(
  rows: ReadonlyArray<ThreadFeedRow>,
  index: number,
): ExpandedReasoningCollapseTarget | null {
  const row = rows[index];
  if (!isExpandedReasoningDetailRow(row)) return null;

  if (row.id.startsWith("work-details:")) {
    const prev = rows[index - 1];
    if (
      prev?.type === "work-toggle" &&
      prev.expanded &&
      row.id === `work-details:${prev.groupId}`
    ) {
      return {
        kind: "work-group",
        groupId: prev.groupId,
        headerRowId: prev.id,
        nextRowId: rows[index + 1]?.id ?? null,
      };
    }
    return null;
  }

  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = rows[cursor]!;
    if (candidate.type === "run-fold") {
      if (!candidate.expanded) return null;
      const foldActivityRunId = candidate.activityRunId ?? candidate.runId;
      let afterIndex = index + 1;
      while (
        afterIndex < rows.length &&
        isExpandedRunFoldDetailRow(rows[afterIndex]!, foldActivityRunId)
      ) {
        afterIndex += 1;
      }
      return {
        kind: "run-fold",
        runId: candidate.runId,
        headerRowId: candidate.id,
        nextRowId: rows[afterIndex]?.id ?? null,
      };
    }
    if (!isRunFoldDetailBacktrackCandidate(candidate)) {
      return null;
    }
  }

  return null;
}

export function resolveCollapseDisclosureAnchor(input: {
  readonly headerRowId: string;
  readonly nextRowId: string | null;
  readonly headerOffset: number | null;
}): { readonly kind: "anchor"; readonly anchorKey: string } | { readonly kind: "scroll-to-end" } {
  if (input.headerOffset === null || input.headerOffset <= 0) {
    return { kind: "anchor", anchorKey: input.headerRowId };
  }
  if (input.nextRowId !== null) {
    return { kind: "anchor", anchorKey: input.nextRowId };
  }
  return { kind: "scroll-to-end" };
}
