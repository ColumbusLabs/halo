import {
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  createFixedTimeDraftRow,
  removeFixedTimeRow,
  suggestNextFixedTime,
  type ScheduledTask,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SCHEDULE,
  editDraft,
  hasScheduledTaskDraftChanges,
  scheduleDraftForTask,
  scheduleFromDraft,
} from "./scheduledTaskDraft";

const multiTask: ScheduledTask = {
  id: ScheduledTaskId.make("mobile-multi"),
  title: "Daily check",
  prompt: "Run status check",
  enabled: true,
  schedule: { type: "fixed_times", timesOfDay: ["14:37", "07:37"] },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "mobile",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  nextRunAt: "2026-07-01T11:37:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("mobile fixed_times draft", () => {
  it("round-trips fixed_times with shared weekdays and detects extra-time changes", () => {
    const initial = editDraft(multiTask);
    expect(initial.schedule.mode).toBe("fixed_time");
    expect(initial.schedule.timeOfDay).toBe("07:37");
    expect(initial.schedule.extraTimesOfDay?.map((row) => row.value)).toEqual(["14:37"]);
    expect(scheduleFromDraft(initial.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(hasScheduledTaskDraftChanges(initial, initial)).toBe(false);

    const added = {
      ...initial,
      schedule: {
        ...initial.schedule,
        extraTimesOfDay: [
          ...(initial.schedule.extraTimesOfDay ?? []),
          createFixedTimeDraftRow("23:00"),
        ],
      },
    };
    expect(hasScheduledTaskDraftChanges(initial, added)).toBe(true);
    expect(scheduleFromDraft(added.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37", "23:00"],
    });
  });

  it("blocks incomplete extra rows and empty weekdays, and collapses single distinct time", () => {
    const draft = scheduleDraftForTask({
      schedule: {
        type: "fixed_times",
        timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
        weekdays: [1, 2, 3, 4, 5],
      },
    });
    expect(scheduleFromDraft(draft)).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      weekdays: [1, 2, 3, 4, 5],
    });
    expect(
      scheduleFromDraft({
        ...draft,
        extraTimesOfDay: [createFixedTimeDraftRow("")],
      }),
    ).toBeNull();
    expect(scheduleFromDraft({ ...draft, weekdays: [] })).toBeNull();

    // Duplicate times collapse to fixed_time.
    expect(
      scheduleFromDraft({
        ...DEFAULT_SCHEDULE,
        timeOfDay: "06:00",
        extraTimesOfDay: [createFixedTimeDraftRow("6:00")],
        weekdays: [2],
      }),
    ).toEqual({
      type: "fixed_time",
      timeOfDay: "06:00",
      weekdays: [2],
    });

    // Minimum one row is preserved and next suggested time avoids collisions.
    const removed = removeFixedTimeRow("07:37", [createFixedTimeDraftRow("14:37")], 0);
    expect(removed).toEqual({ timeOfDay: "14:37", extraTimesOfDay: [] });
    expect(removeFixedTimeRow(removed.timeOfDay, removed.extraTimesOfDay, 0)).toEqual(removed);
    expect(suggestNextFixedTime(["07:37", "08:37"])).toBe("09:37");
  });
});
