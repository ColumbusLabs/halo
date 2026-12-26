import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import {
  deriveMessagesTimelineRows,
  timelineTurnFoldRunIdsByEntryId,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";

const runId = RunId.make("turn-1");
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

function message(
  id: string,
  role: "user" | "assistant",
  second: number,
  endedSecond = second,
  streaming = false,
  replyRunId = runId,
): TimelineEntry {
  return {
    id,
    kind: "message",
    createdAt: at(second),
    message: {
      id: MessageId.make(id),
      role,
      text: id,
      runId: role === "user" ? null : replyRunId,
      createdAt: at(second),
      updatedAt: at(endedSecond),
      streaming,
    },
  };
}

function tool(id: string, second: number, endedSecond = second): TimelineEntry {
  return {
    id,
    kind: "work",
    createdAt: at(second),
    entry: {
      id,
      createdAt: at(second),
      runId,
      label: "Ran command",
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      projectedItem: {
        item: {
          type: "command_execution",
          status: "completed",
          completedAt: DateTime.makeUnsafe(at(endedSecond)),
        },
      } as never,
    },
  };
}

function compaction(id: string, second: number): TimelineEntry {
  return {
    id,
    kind: "work",
    createdAt: at(second),
    entry: {
      id,
      createdAt: at(second),
      runId,
      label: "Context compacted",
      tone: "info",
      itemType: "context_compaction",
      sourceActivityKind: "context-compaction",
    } as never,
  };
}

function rows(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  options: {
    expandedRunIds?: ReadonlySet<RunId>;
    toolCallVisibility?: "zen";
  } = {},
): MessagesTimelineRow[] {
  return deriveMessagesTimelineRows({
    timelineEntries,
    isWorking: false,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    ...options,
  });
}

const ids = (derived: ReadonlyArray<MessagesTimelineRow>) => derived.map((row) => row.id);
const folds = (derived: ReadonlyArray<MessagesTimelineRow>) =>
  derived.flatMap((row) => (row.kind === "turn-fold" ? [[String(row.runId), row.label]] : []));

const turn = [
  message("user", "user", 0),
  tool("read", 1, 2),
  message("plan", "assistant", 3, 4),
  tool("edit", 5, 34),
  message("progress", "assistant", 35, 36),
  tool("test", 37, 46),
  message("final", "assistant", 47, 50),
];

describe("Halo turn folds", () => {
  it("keeps every reply on screen and gives each stretch of work its own row", () => {
    expect(ids(rows(turn))).toEqual([
      "user",
      "turn-fold:turn-1",
      "plan",
      "turn-fold:turn-1:reply:plan",
      "progress",
      "turn-fold:turn-1:reply:progress",
      "final",
    ]);
    // The first row keeps the whole turn's time; later rows run from one reply to the next.
    expect(folds(rows(turn))).toEqual([
      ["turn-1", "Worked for 50s"],
      ["turn-1:reply:plan", "Worked for 31s"],
      ["turn-1:reply:progress", "Worked for 11s"],
    ]);
  });

  it("opens one stretch of work at a time", () => {
    const opened = rows(turn, { expandedRunIds: new Set([RunId.make("turn-1:reply:plan")]) });
    expect(ids(opened)).toContain("edit");
    expect(ids(opened)).not.toContain("read");
    expect(ids(opened)).not.toContain("test");
  });

  it("adds no row above a reply that opens the turn", () => {
    const opening = [
      message("user", "user", 0),
      message("plan", "assistant", 1, 2),
      tool("read", 3, 4),
      message("progress", "assistant", 5, 6),
      tool("edit", 7, 18),
      message("final", "assistant", 19, 20),
    ];
    expect(ids(rows(opening))).toEqual([
      "user",
      "plan",
      "turn-fold:turn-1",
      "progress",
      "turn-fold:turn-1:reply:progress",
      "final",
    ]);
    expect(folds(rows(opening))).toEqual([
      ["turn-1", "Worked for 20s"],
      ["turn-1:reply:progress", "Worked for 13s"],
    ]);
  });

  it("adds no row between replies that have no work between them", () => {
    const entries = [
      message("user", "user", 0),
      tool("read", 1),
      message("plan", "assistant", 2),
      message("more", "assistant", 3),
      message("final", "assistant", 4),
    ];
    expect(ids(rows(entries))).toEqual(["user", "turn-fold:turn-1", "plan", "more", "final"]);
  });

  it("leaves a turn of replies alone unfolded", () => {
    const entries = [
      message("user", "user", 0),
      message("plan", "assistant", 2),
      message("final", "assistant", 4),
    ];
    expect(ids(rows(entries))).toEqual(["user", "plan", "final"]);
  });

  it("does not fold a turn that is still streaming", () => {
    const streaming = [...turn.slice(0, -1), message("final", "assistant", 47, 47, true)];
    expect(folds(rows(streaming))).toEqual([]);
  });

  it("leaves zen as the final answer alone", () => {
    expect(ids(rows(turn, { toolCallVisibility: "zen" }))).toEqual(["user", "final"]);
  });

  it("reports the row that hides each entry, so find and citations open it", () => {
    const byEntry = timelineTurnFoldRunIdsByEntryId(
      {
        timelineEntries: turn,
        latestRun: null,
        runningRunId: null,
        isWorking: false,
      },
      mSource,
    );
    expect(
      ["read", "edit", "test", "plan", "final"].map((id) => byEntry.get(id)?.toString()),
    ).toEqual(["turn-1", "turn-1:reply:plan", "turn-1:reply:progress", undefined, undefined]);
  });

  it("keeps an earlier compaction divider folded when it sits alone between replies", () => {
    const entries = [
      message("user", "user", 0),
      tool("read", 1, 2),
      message("plan", "assistant", 3),
      compaction("compaction-1", 4),
      message("more", "assistant", 5),
      compaction("compaction-2", 6),
      tool("edit", 7, 8),
      message("final", "assistant", 9),
    ];
    const shown = ids(rows(entries));
    expect(shown).not.toContain("compaction-1");
    expect(shown).toContain("plan");
    expect(shown).toContain("more");
    expect(shown).toContain("final");
  });

  it("keeps a finished delegated task's wake in the work it folds into", () => {
    const wakeRunId = RunId.make("wake-1");
    const entries: TimelineEntry[] = [
      message("user", "user", 0),
      {
        id: "task",
        kind: "event",
        createdAt: at(1),
        projectedItem: {
          item: {
            type: "subagent",
            status: "completed",
            runId,
            subagentId: "task-1",
            childThreadId: null,
          },
        } as never,
      },
      message("waiting", "assistant", 2),
      {
        id: "task-finished",
        kind: "work",
        createdAt: at(10),
        entry: {
          id: "task-finished",
          createdAt: at(10),
          runId: wakeRunId,
          label: "Delegated task finished",
          tone: "info",
          itemType: "notification",
          projectedItem: {
            item: {
              type: "notification",
              status: "completed",
              outcome: "completed",
              source: { kind: "delegated_task", taskIds: ["task-1"] },
              summary: 'Delegated task "Review" finished',
            },
          } as never,
        },
      },
      message("final", "assistant", 11, 11, false, wakeRunId),
    ];
    const collapsed = rows(entries);
    expect(ids(collapsed)).toEqual([
      "user",
      "turn-fold:turn-1",
      "waiting",
      "turn-fold:turn-1:reply:waiting",
      "final",
    ]);
    const opened = rows(entries, {
      expandedRunIds: new Set([RunId.make("turn-1:reply:waiting")]),
    });
    expect(ids(opened)).toContain("task-finished");
  });

  it("labels reasoning-only stretches as Thought and appends edited file counts", () => {
    const thoughtOnly: TimelineEntry = {
      id: "thought-1",
      kind: "work",
      createdAt: at(1),
      entry: {
        id: "thought-1",
        createdAt: at(1),
        runId,
        label: "Thought",
        detail: "Planning the change",
        tone: "thinking",
        itemType: "reasoning",
        toolLifecycleStatus: "completed",
      },
    };
    const fileEdit = (id: string, files: string[], second: number): TimelineEntry => ({
      id,
      kind: "work",
      createdAt: at(second),
      entry: {
        id,
        createdAt: at(second),
        runId,
        label: "Edited file",
        requestKind: "file-change",
        changedFiles: files,
        tone: "tool",
        itemType: "file_change",
        toolLifecycleStatus: "completed",
      },
    });

    const singleThought = [
      message("user", "user", 0),
      thoughtOnly,
      message("final", "assistant", 6, 6),
    ];
    expect(folds(rows(singleThought))).toEqual([["turn-1", "Thought for 6s"]]);

    const mixedStretches = [
      message("user", "user", 0),
      thoughtOnly,
      message("plan", "assistant", 5, 5),
      fileEdit("edit-1", ["src/a.ts"], 6),
      message("progress", "assistant", 12, 12),
      fileEdit("edit-2", ["src/a.ts", "src/b.ts"], 13),
      message("final", "assistant", 20, 20),
    ];
    expect(folds(rows(mixedStretches))).toEqual([
      ["turn-1", "Thought for 20s"],
      ["turn-1:reply:plan", "Worked for 7s · changed 1 file"],
      ["turn-1:reply:progress", "Worked for 8s · changed 2 files"],
    ]);
  });

  it("invalidates cached fold splits when an entry inside a historical turn changes", () => {
    const fileEdit = (id: string, files: string[], second: number): TimelineEntry => ({
      id,
      kind: "work",
      createdAt: at(second),
      entry: {
        id,
        createdAt: at(second),
        runId,
        label: "Edited file",
        requestKind: "file-change",
        changedFiles: files,
        tone: "tool",
        itemType: "file_change",
        toolLifecycleStatus: "completed",
      },
    });

    const initial = [
      message("user", "user", 0),
      fileEdit("edit-1", ["src/a.ts"], 2),
      message("plan", "assistant", 5, 5),
      fileEdit("edit-2", ["src/b.ts"], 6),
      message("final", "assistant", 12, 12),
    ];
    expect(folds(rows(initial))).toEqual([
      ["turn-1", "Worked for 12s · changed 1 file"],
      ["turn-1:reply:plan", "Worked for 7s · changed 1 file"],
    ]);

    // Mutate an entry inside the same turn (new TimelineEntry reference with more changed files & later end).
    const updated = [
      initial[0]!,
      initial[1]!,
      initial[2]!,
      fileEdit("edit-2", ["src/b.ts", "src/c.ts", "src/d.ts"], 6),
      message("final", "assistant", 18, 18),
    ];
    expect(folds(rows(updated))).toEqual([
      ["turn-1", "Worked for 18s · changed 1 file"],
      ["turn-1:reply:plan", "Worked for 13s · changed 3 files"],
    ]);
  });
});
