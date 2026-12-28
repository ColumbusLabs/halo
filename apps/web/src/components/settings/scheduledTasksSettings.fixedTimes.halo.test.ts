import {
  MAX_FIXED_TIMES_OF_DAY,
  createFixedTimeDraftRow,
  evaluateFixedTimesSaveGuard,
  removeFixedTimeRow,
  resolveFixedTimesSupport,
} from "@t3tools/contracts/fixedTimes.halo";
import { ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it } from "vite-plus/test";

import {
  rebaseTaskDraft,
  scheduleDraftErrors,
  scheduleFromDraft,
  scheduleLabel,
  taskToDraft,
} from "./scheduledTasksSettings.logic";

const baseTask: ScheduledTask = {
  id: ScheduledTaskId.make("multi-task"),
  title: "Daily summary",
  prompt: "Summarize activity",
  enabled: true,
  schedule: { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  nextRunAt: "2026-07-01T11:37:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("web fixed_times draft and labels", () => {
  it("round-trips multiple times with shared weekdays and collapses duplicates to fixed_time", () => {
    const draft = taskToDraft({
      ...baseTask,
      schedule: {
        type: "fixed_times",
        timesOfDay: ["23:00", "05:00", "17:00", "11:00"],
        weekdays: [1, 2, 3, 4, 5],
      },
    });
    expect(draft.scheduleMode).toBe("fixed");
    expect(draft.timeOfDay).toBe("05:00");
    expect(draft.extraTimesOfDay?.map((row) => row.value)).toEqual(["11:00", "17:00", "23:00"]);
    expect(scheduleFromDraft(draft)).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      weekdays: [1, 2, 3, 4, 5],
    });

    // Duplicate times collapse to a single fixed_time schedule.
    const dupDraft = {
      ...draft,
      timeOfDay: "07:37",
      extraTimesOfDay: [createFixedTimeDraftRow("7:37")],
    };
    expect(scheduleFromDraft(dupDraft)).toEqual({
      type: "fixed_time",
      timeOfDay: "07:37",
      weekdays: [1, 2, 3, 4, 5],
    });

    // Removing down to one row emits fixed_time and keeps minimum one row.
    const oneLeft = removeFixedTimeRow(dupDraft.timeOfDay, dupDraft.extraTimesOfDay, 1);
    expect(oneLeft).toEqual({ timeOfDay: "07:37", extraTimesOfDay: [] });
    expect(removeFixedTimeRow(oneLeft.timeOfDay, oneLeft.extraTimesOfDay, 0)).toEqual(oneLeft);
  });

  it("blocks incomplete extra rows from saving", () => {
    const draft = taskToDraft(baseTask);
    const incomplete = {
      ...draft,
      extraTimesOfDay: [createFixedTimeDraftRow("14:37"), createFixedTimeDraftRow("")],
    };
    expect(scheduleDraftErrors(incomplete)).toEqual([
      { title: "Invalid run time", description: "Pick a time for each run." },
    ]);
    expect(scheduleFromDraft(incomplete)).toBeNull();
  });

  it("enforces the 1440 raw times cap and preserves fixed_times across pause and resume", () => {
    const draft = taskToDraft(baseTask);
    const paused = { ...draft, enabled: false };
    expect(scheduleFromDraft(paused)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    const resumed = { ...paused, enabled: true };
    expect(scheduleFromDraft(resumed)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });

    const atCap = {
      ...draft,
      timeOfDay: "00:00",
      extraTimesOfDay: Array.from({ length: MAX_FIXED_TIMES_OF_DAY - 1 }, (_, index) => {
        const minute = index + 1;
        const hh = String(Math.floor(minute / 60)).padStart(2, "0");
        const mm = String(minute % 60).padStart(2, "0");
        return createFixedTimeDraftRow(`${hh}:${mm}`);
      }),
    };
    expect(scheduleDraftErrors(atCap)).toEqual([]);
    const builtAtCap = scheduleFromDraft(atCap);
    expect(builtAtCap?.type).toBe("fixed_times");
    if (builtAtCap?.type === "fixed_times") {
      expect(builtAtCap.timesOfDay).toHaveLength(MAX_FIXED_TIMES_OF_DAY);
    }

    const overCap = {
      ...draft,
      timeOfDay: "09:00",
      extraTimesOfDay: Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, () =>
        createFixedTimeDraftRow("09:00"),
      ),
    };
    expect(scheduleDraftErrors(overCap)).toEqual([
      { title: "Invalid run time", description: "Enter at most 1440 run times." },
    ]);
    expect(scheduleFromDraft(overCap)).toBeNull();
  });

  it("guards saves across loading, errored/stale, disconnected, and unsupported environments", () => {
    const draft = taskToDraft(baseTask);
    const multiSchedule = scheduleFromDraft(draft);
    expect(multiSchedule?.type).toBe("fixed_times");

    // Switching to an environment whose list is loading, errored (with stale data), or disconnected blocks without false unsupported alert.
    const loadingSupport = resolveFixedTimesSupport({
      connected: true,
      loaded: false,
      error: null,
      supportsFixedTimes: undefined,
    });
    const staleErrorSupport = resolveFixedTimesSupport({
      connected: true,
      loaded: true,
      error: "The environment request failed.",
      supportsFixedTimes: true,
    });
    const disconnectedSupport = resolveFixedTimesSupport({
      connected: false,
      loaded: true,
      error: null,
      supportsFixedTimes: false,
    });
    expect(evaluateFixedTimesSaveGuard(multiSchedule, loadingSupport)).toBe("block_unknown");
    expect(evaluateFixedTimesSaveGuard(multiSchedule, staleErrorSupport)).toBe("block_unknown");
    expect(evaluateFixedTimesSaveGuard(multiSchedule, disconnectedSupport)).toBe("block_unknown");

    // Once the environment loads without supportsFixedTimes, saving rejects as unsupported until reduced to one time.
    const unsupportedSupport = resolveFixedTimesSupport({
      connected: true,
      loaded: true,
      error: null,
      supportsFixedTimes: undefined,
    });
    expect(evaluateFixedTimesSaveGuard(multiSchedule, unsupportedSupport)).toBe(
      "reject_unsupported",
    );
    const singleSchedule = scheduleFromDraft({ ...draft, extraTimesOfDay: [] });
    expect(evaluateFixedTimesSaveGuard(singleSchedule, unsupportedSupport)).toBe("allow");
  });

  it("formats compact summaries of all times with shared weekdays and server time zone", () => {
    const summerRun = "2026-07-01T11:37:00.000Z";
    expect(
      scheduleLabel(
        { type: "fixed_times", timesOfDay: ["14:37", "07:37"] },
        "24-hour",
        "America/New_York",
        summerRun,
      ),
    ).toBe("Daily at 07:37, 14:37 EDT");

    expect(
      scheduleLabel(
        { type: "fixed_times", timesOfDay: ["05:00", "11:00", "17:00", "23:00"] },
        "24-hour",
        "America/New_York",
        summerRun,
      ),
    ).toBe("Daily at 05:00, 11:00, 17:00, 23:00 EDT");

    expect(
      scheduleLabel(
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"], weekdays: [1, 2, 3, 4, 5] },
        "24-hour",
        "America/New_York",
        summerRun,
      ),
    ).toBe("Weekdays at 07:37, 14:37 EDT");

    expect(
      scheduleLabel(
        { type: "fixed_time", timeOfDay: "06:00", weekdays: [2] },
        "24-hour",
        "America/New_York",
        summerRun,
        undefined,
        "en-US",
      ),
    ).toBe("Tue at 06:00 EDT");
  });

  it("takes run times added elsewhere while keeping a local edit", () => {
    const single = taskToDraft({
      ...baseTask,
      schedule: { type: "fixed_time", timeOfDay: "07:37" },
    });
    const renamed = rebaseTaskDraft(
      { base: single, draft: { ...single, title: "Mine" } },
      baseTask,
    );
    expect(renamed.draft.title).toBe("Mine");
    expect(scheduleFromDraft(renamed.draft)).toEqual(baseTask.schedule);

    const retimed = rebaseTaskDraft(
      { base: single, draft: { ...single, timeOfDay: "09:00" } },
      baseTask,
    );
    expect(scheduleFromDraft(retimed.draft)).toEqual({ type: "fixed_time", timeOfDay: "09:00" });
  });

  it("keeps the time rows of an update that leaves the times alone", () => {
    const opened = taskToDraft(baseTask);
    const updated = rebaseTaskDraft({ base: opened, draft: opened }, { ...baseTask, title: "New" });
    expect(updated.draft.title).toBe("New");
    expect(updated.draft.extraTimesOfDay).toBe(opened.extraTimesOfDay);
  });
});
