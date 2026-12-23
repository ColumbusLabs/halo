import {
  MessageId,
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
  type ThreadFeedActivity,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
} from "../../lib/threadActivity";
import type { ThreadFeedRow } from "./pending-thread-feed";
import {
  COLLAPSIBLE_REASONING_MIN_HEIGHT,
  isReasoningTallEnoughToCollapse,
  resolveCollapseDisclosureAnchor,
  resolveExpandedReasoningCollapseTarget,
} from "./reasoningCollapse.halo";

const threadId = ThreadId.make("thread-1");
const runId1 = RunId.make("run-1");
const runId2 = RunId.make("run-2");

function baseItem(
  id: string,
  updatedAt: string,
  ordinal: number,
  runId: RunId | null = runId1,
  status: "running" | "completed" = "completed",
) {
  const timestamp = DateTime.makeUnsafe(updatedAt);
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title: null,
    startedAt: timestamp,
    completedAt: status === "completed" ? timestamp : null,
    updatedAt: timestamp,
  };
}

function projected(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
}

function makeActivityFromItem(
  item: OrchestrationV2TurnItem,
  position: number,
  groupedToolDetail?: boolean,
): ThreadFeedActivity {
  const feed = buildThreadFeed([projected(item, position)]);
  const group = feed.find((entry) => entry.type === "activity-group");
  if (group?.type !== "activity-group" || group.activities.length === 0) {
    throw new Error(`Expected activity-group for item ${item.id}`);
  }
  const activity = group.activities[0]!;
  return groupedToolDetail === undefined ? activity : { ...activity, groupedToolDetail };
}

function reasoningItem(
  id: string,
  ordinal: number,
  options: {
    readonly runId?: RunId;
    readonly status?: "running" | "completed";
    readonly text?: string;
  } = {},
): OrchestrationV2TurnItem {
  const status = options.status ?? "completed";
  return {
    ...baseItem(id, "2026-06-20T00:00:02.000Z", ordinal, options.runId ?? runId1, status),
    type: "reasoning",
    text: options.text ?? "Thinking through the problem carefully.\n\nStep 2: verify details.",
    streaming: status === "running",
  };
}

function commandToolItem(
  id: string,
  ordinal: number,
  runId: RunId = runId1,
): OrchestrationV2TurnItem {
  return {
    ...baseItem(id, "2026-06-20T00:00:03.000Z", ordinal, runId, "completed"),
    type: "command_execution",
    input: "git status",
    output: "clean",
    exitCode: 0,
  };
}

function subagentItem(id: string, ordinal: number, runId: RunId = runId1): OrchestrationV2TurnItem {
  return {
    ...baseItem(id, "2026-06-20T00:00:04.000Z", ordinal, runId, "completed"),
    type: "subagent",
    subagentId: NodeId.make(`subagent-${id}`),
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    childThreadId: ThreadId.make(`sub-${id}`),
    prompt: "Inspect files",
    result: "Done",
  };
}

function proposedPlanItem(
  id: string,
  ordinal: number,
  runId: RunId = runId1,
): OrchestrationV2TurnItem {
  return {
    ...baseItem(id, "2026-06-20T00:00:05.000Z", ordinal, runId, "completed"),
    type: "proposed_plan",
    planId: PlanId.make(`plan-${id}`),
    markdown: "# Plan\n- Step 1",
    streaming: false,
  };
}

function assistantMessageItem(
  id: string,
  ordinal: number,
  runId: RunId = runId1,
): OrchestrationV2TurnItem {
  return {
    ...baseItem(id, "2026-06-20T00:00:06.000Z", ordinal, runId, "completed"),
    type: "assistant_message",
    messageId: MessageId.make(`msg-${id}`),
    text: "Here is the answer.",
    streaming: false,
    phase: "final_answer",
  };
}

describe("resolveExpandedReasoningCollapseTarget", () => {
  it("resolves a live expanded run-fold at the tail with nextRowId null", () => {
    const items = [projected(reasoningItem("reason-live", 1, { status: "running" }), 0)];
    const rawFeed = buildThreadFeed(items);
    const latestRun: ThreadFeedLatestRun = {
      runId: runId1,
      status: "running",
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: null,
    };
    const collapsedRows = deriveThreadFeedPresentation(
      rawFeed,
      latestRun,
      new Set(),
      new Set(),
      "2026-06-20T00:00:00.000Z",
    );
    const collapsedFold = collapsedRows.find((row) => row.type === "run-fold");
    if (collapsedFold?.type !== "run-fold") throw new Error("Expected live run-fold");

    const rows = deriveThreadFeedPresentation(
      rawFeed,
      latestRun,
      new Set([collapsedFold.runId]),
      new Set(),
      "2026-06-20T00:00:00.000Z",
    );

    const reasoningIndex = rows.findIndex(
      (row) =>
        row.type === "activity-group" && row.activities[0]?.projectedItem.item.type === "reasoning",
    );
    expect(reasoningIndex).toBeGreaterThan(0);

    const foldRow = rows[0];
    expect(foldRow?.type).toBe("run-fold");
    expect(resolveExpandedReasoningCollapseTarget(rows, reasoningIndex)).toEqual({
      kind: "run-fold",
      runId: collapsedFold.runId,
      headerRowId: foldRow!.id,
      nextRowId: null,
    });
  });

  it("resolves a finished expanded run-fold followed by an assistant message", () => {
    const items = [
      projected(reasoningItem("reason-1", 1), 0),
      projected(assistantMessageItem("ans-1", 2), 1),
    ];
    const rawFeed = buildThreadFeed(items);
    const latestRun: ThreadFeedLatestRun = {
      runId: runId1,
      status: "completed",
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: "2026-06-20T00:00:06.000Z",
    };
    const collapsedRows = deriveThreadFeedPresentation(rawFeed, latestRun, new Set());
    const collapsedFold = collapsedRows.find((row) => row.type === "run-fold");
    if (collapsedFold?.type !== "run-fold") throw new Error("Expected finished run-fold");

    const rows = deriveThreadFeedPresentation(rawFeed, latestRun, new Set([collapsedFold.runId]));

    const reasoningIndex = rows.findIndex(
      (row) =>
        row.type === "activity-group" && row.activities[0]?.projectedItem.item.type === "reasoning",
    );
    const assistantRow = rows.find((row) => row.type === "message");
    expect(assistantRow).toBeDefined();

    expect(resolveExpandedReasoningCollapseTarget(rows, reasoningIndex)).toEqual({
      kind: "run-fold",
      runId: collapsedFold.runId,
      headerRowId: collapsedFold.id,
      nextRowId: assistantRow!.id,
    });
  });

  it("walks past tool details, subagents of the same run, and viewed images, stopping before standalone rows", () => {
    const toolBefore = makeActivityFromItem(commandToolItem("cmd-1", 1, runId1), 0, true);
    const reasoning = makeActivityFromItem(
      reasoningItem("reason-2", 2, { runId: runId1 }),
      1,
      true,
    );
    const toolAfter = makeActivityFromItem(commandToolItem("cmd-2", 3, runId1), 2, true);
    const subagentSameRun = makeActivityFromItem(subagentItem("sub-1", 4, runId1), 3);
    const planRow = makeActivityFromItem(proposedPlanItem("plan-1", 5, runId1), 4);
    const foldId = RunId.make("block-1");

    const rows: ReadonlyArray<ThreadFeedRow> = [
      {
        type: "run-fold",
        id: `run-fold:${foldId}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        runId: foldId,
        activityRunId: runId1,
        label: "Worked for 5s",
        expanded: true,
      },
      {
        type: "activity-group",
        id: `work-detail:${toolBefore.id}`,
        createdAt: toolBefore.createdAt,
        runId: runId1,
        activities: [toolBefore],
      },
      {
        type: "activity-group",
        id: `work-detail:${reasoning.id}`,
        createdAt: reasoning.createdAt,
        runId: runId1,
        activities: [reasoning],
      },
      {
        type: "activity-group",
        id: `work-detail:${toolAfter.id}`,
        createdAt: toolAfter.createdAt,
        runId: runId1,
        activities: [toolAfter],
      },
      {
        type: "viewed-images",
        id: "work-images:group-1",
        createdAt: "2026-06-20T00:00:03.500Z",
        runId: runId1,
        images: [],
      },
      {
        type: "activity-group",
        id: `subagent:${subagentSameRun.id}`,
        createdAt: subagentSameRun.createdAt,
        runId: runId1,
        activities: [subagentSameRun],
      },
      {
        type: "activity-group",
        id: `plan:${planRow.id}`,
        createdAt: planRow.createdAt,
        runId: runId1,
        activities: [planRow],
      },
    ];

    expect(resolveExpandedReasoningCollapseTarget(rows, 2)).toEqual({
      kind: "run-fold",
      runId: foldId,
      headerRowId: `run-fold:${foldId}`,
      nextRowId: `plan:${planRow.id}`,
    });

    // Stops before a standalone subagent from a different run or a message.
    const subagentOtherRun = makeActivityFromItem(subagentItem("sub-2", 6, runId2), 5);
    const rowsWithOtherRunSubagent: ReadonlyArray<ThreadFeedRow> = [
      ...rows.slice(0, 5),
      {
        type: "activity-group",
        id: `subagent:${subagentOtherRun.id}`,
        createdAt: subagentOtherRun.createdAt,
        runId: runId2,
        activities: [subagentOtherRun],
      },
    ];
    expect(resolveExpandedReasoningCollapseTarget(rowsWithOtherRunSubagent, 2)?.nextRowId).toBe(
      `subagent:${subagentOtherRun.id}`,
    );

    const rowsWithMessageAfter: ReadonlyArray<ThreadFeedRow> = [
      ...rows.slice(0, 4),
      {
        type: "message",
        id: "msg-after",
        createdAt: "2026-06-20T00:00:06.000Z",
        message: {
          id: MessageId.make("msg-after"),
          role: "assistant",
          text: "Done.",
          attachments: [],
          runId: runId1,
          streaming: false,
          visibility: "local",
          sourceThreadId: threadId,
          createdAt: "2026-06-20T00:00:06.000Z",
          updatedAt: "2026-06-20T00:00:06.000Z",
        },
      },
    ];
    expect(resolveExpandedReasoningCollapseTarget(rowsWithMessageAfter, 2)?.nextRowId).toBe(
      "msg-after",
    );
  });

  it("returns null when the enclosing run-fold is collapsed", () => {
    const reasoning = makeActivityFromItem(reasoningItem("reason-3", 1), 0, true);
    const foldId = RunId.make("block-collapsed");
    const rows: ReadonlyArray<ThreadFeedRow> = [
      {
        type: "run-fold",
        id: `run-fold:${foldId}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        runId: foldId,
        label: "Worked for 3s",
        expanded: false,
      },
      {
        type: "activity-group",
        id: `work-detail:${reasoning.id}`,
        createdAt: reasoning.createdAt,
        runId: runId1,
        activities: [reasoning],
      },
    ];

    expect(resolveExpandedReasoningCollapseTarget(rows, 1)).toBeNull();
  });

  it("resolves an expanded Thought process work-toggle and its nextRowId", () => {
    const reasoning = makeActivityFromItem(reasoningItem("reason-wg", 1), 0, true);
    const groupId = "group-thought";
    const rows: ReadonlyArray<ThreadFeedRow> = [
      {
        type: "work-toggle",
        id: `work-toggle:${groupId}`,
        createdAt: "2026-06-20T00:00:01.000Z",
        runId: runId1,
        groupId,
        hiddenCount: 1,
        expanded: true,
        summary: "Thought process",
        summaryKind: "reasoning",
        hasFailure: false,
        live: false,
        shimmer: false,
      },
      {
        type: "activity-group",
        id: `work-details:${groupId}`,
        createdAt: reasoning.createdAt,
        runId: runId1,
        activities: [reasoning],
      },
      {
        type: "message",
        id: "msg-next",
        createdAt: "2026-06-20T00:00:06.000Z",
        message: {
          id: MessageId.make("msg-next"),
          role: "assistant",
          text: "Answer",
          attachments: [],
          runId: runId1,
          streaming: false,
          visibility: "local",
          sourceThreadId: threadId,
          createdAt: "2026-06-20T00:00:06.000Z",
          updatedAt: "2026-06-20T00:00:06.000Z",
        },
      },
    ];

    expect(resolveExpandedReasoningCollapseTarget(rows, 1)).toEqual({
      kind: "work-group",
      groupId,
      headerRowId: `work-toggle:${groupId}`,
      nextRowId: "msg-next",
    });
    expect(resolveExpandedReasoningCollapseTarget(rows.slice(0, 2), 1)).toEqual({
      kind: "work-group",
      groupId,
      headerRowId: `work-toggle:${groupId}`,
      nextRowId: null,
    });
  });

  it("returns null for non-reasoning, non-groupedToolDetail, or non-matching rows", () => {
    const nonGroupedReasoning = makeActivityFromItem(reasoningItem("reason-plain", 1), 0, false);
    const groupedTool = makeActivityFromItem(commandToolItem("cmd-plain", 2), 1, true);
    const groupedReasoning = makeActivityFromItem(reasoningItem("reason-two", 3), 2, true);
    const foldId = RunId.make("block-other");

    const rows: ReadonlyArray<ThreadFeedEntry> = [
      {
        type: "run-fold",
        id: `run-fold:${foldId}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        runId: foldId,
        label: "Worked",
        expanded: true,
      },
      {
        type: "activity-group",
        id: `work-detail:${nonGroupedReasoning.id}`,
        createdAt: nonGroupedReasoning.createdAt,
        runId: runId1,
        activities: [nonGroupedReasoning],
      },
      {
        type: "activity-group",
        id: `work-detail:${groupedTool.id}`,
        createdAt: groupedTool.createdAt,
        runId: runId1,
        activities: [groupedTool],
      },
      {
        type: "activity-group",
        id: "work-detail:multi",
        createdAt: groupedReasoning.createdAt,
        runId: runId1,
        activities: [groupedReasoning, groupedReasoning],
      },
    ];

    expect(resolveExpandedReasoningCollapseTarget(rows, 0)).toBeNull();
    expect(resolveExpandedReasoningCollapseTarget(rows, 1)).toBeNull();
    expect(resolveExpandedReasoningCollapseTarget(rows, 2)).toBeNull();
    expect(resolveExpandedReasoningCollapseTarget(rows, 3)).toBeNull();
    expect(resolveExpandedReasoningCollapseTarget(rows, 99)).toBeNull();
  });
});

describe("resolveCollapseDisclosureAnchor", () => {
  it("anchors on headerRowId when header is visible or headerOffset is null", () => {
    expect(
      resolveCollapseDisclosureAnchor({
        headerRowId: "run-fold:1",
        nextRowId: "msg-2",
        headerOffset: null,
      }),
    ).toEqual({ kind: "anchor", anchorKey: "run-fold:1" });

    expect(
      resolveCollapseDisclosureAnchor({
        headerRowId: "run-fold:1",
        nextRowId: "msg-2",
        headerOffset: 0,
      }),
    ).toEqual({ kind: "anchor", anchorKey: "run-fold:1" });

    expect(
      resolveCollapseDisclosureAnchor({
        headerRowId: "run-fold:1",
        nextRowId: "msg-2",
        headerOffset: -24,
      }),
    ).toEqual({ kind: "anchor", anchorKey: "run-fold:1" });
  });

  it("anchors on nextRowId when header is scrolled off top and nextRowId exists", () => {
    expect(
      resolveCollapseDisclosureAnchor({
        headerRowId: "run-fold:1",
        nextRowId: "msg-2",
        headerOffset: 120,
      }),
    ).toEqual({ kind: "anchor", anchorKey: "msg-2" });
  });

  it("returns scroll-to-end when header is scrolled off top and nextRowId is null", () => {
    expect(
      resolveCollapseDisclosureAnchor({
        headerRowId: "run-fold:1",
        nextRowId: null,
        headerOffset: 48,
      }),
    ).toEqual({ kind: "scroll-to-end" });
  });
});

describe("isReasoningTallEnoughToCollapse", () => {
  it("requires height at least COLLAPSIBLE_REASONING_MIN_HEIGHT (220)", () => {
    expect(COLLAPSIBLE_REASONING_MIN_HEIGHT).toBe(220);
    expect(isReasoningTallEnoughToCollapse(0)).toBe(false);
    expect(isReasoningTallEnoughToCollapse(219.5)).toBe(false);
    expect(isReasoningTallEnoughToCollapse(220)).toBe(true);
    expect(isReasoningTallEnoughToCollapse(480)).toBe(true);
  });
});
