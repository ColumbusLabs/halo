import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ForwardCompatibleArray } from "./baseSchemas.ts";
import {
  buildFixedTimeSchedule,
  createFixedTimeDraftRow,
  draftFixedTimes,
  evaluateFixedTimesSaveGuard,
  fixedScheduleTimesOfDay,
  hasMultipleDistinctFixedTimes,
  isFixedTimeSchedule,
  MAX_FIXED_TIMES_OF_DAY,
  normalizeFixedTimeOfDay,
  normalizeFixedTimesOfDay,
  normalizeFixedWeekdays,
  removeFixedTimeRow,
  resolveFixedTimesSupport,
  splitFixedScheduleTimes,
  suggestNextFixedTime,
  updateFixedTimeRow,
} from "./fixedTimes.halo.ts";
import {
  OrchestratorMcpSaveScheduledTaskInput,
  OrchestratorMcpScheduleTaskInput,
} from "./orchestratorMcp.ts";
import {
  ScheduledTaskListResult,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
} from "./scheduledTask.ts";

const decodeSchedule = Schema.decodeUnknownSync(ScheduledTaskSchedule);
const decodeUpsertSchedule = Schema.decodeUnknownSync(ScheduledTaskUpsertSchedule);
const decodeListResult = Schema.decodeUnknownSync(ScheduledTaskListResult);
const decodeMcpScheduleInput = Schema.decodeUnknownSync(OrchestratorMcpScheduleTaskInput);
const decodeMcpSaveInput = Schema.decodeUnknownSync(OrchestratorMcpSaveScheduledTaskInput);
const LegacyListResult = Schema.Struct({
  tasks: ForwardCompatibleArray(
    Schema.Struct({
      id: Schema.String,
      schedule: Schema.Struct({
        type: Schema.Literal("fixed_time"),
        timeOfDay: Schema.String,
      }),
    }),
  ),
});
const decodeLegacyListResult = Schema.decodeUnknownSync(LegacyListResult);

describe("fixedTimes.halo pure helpers", () => {
  it("validates and zero-pads H:MM and HH:MM inputs", () => {
    expect(normalizeFixedTimeOfDay("7:37")).toBe("07:37");
    expect(normalizeFixedTimeOfDay(" 07:37 ")).toBe("07:37");
    expect(normalizeFixedTimeOfDay("0:05")).toBe("00:05");
    expect(normalizeFixedTimeOfDay("23:59")).toBe("23:59");
    for (const invalid of ["", "   ", "24:00", "25:00", "7:5", "09:60", "-1:00", "noon"]) {
      expect(normalizeFixedTimeOfDay(invalid)).toBeNull();
    }
  });

  it("pads, sorts, deduplicates, and rejects empty or partially invalid lists", () => {
    expect(normalizeFixedTimesOfDay(["23:00", "5:00", "17:00", "11:00", "05:00"])).toEqual([
      "05:00",
      "11:00",
      "17:00",
      "23:00",
    ]);
    expect(normalizeFixedTimesOfDay(["14:37", "7:37"])).toEqual(["07:37", "14:37"]);
    expect(normalizeFixedTimesOfDay([])).toBeNull();
    expect(normalizeFixedTimesOfDay(["07:37", ""])).toBeNull();
    expect(normalizeFixedTimesOfDay(["07:37", "24:00"])).toBeNull();
  });

  it("emits fixed_time for one distinct time and fixed_times for multiple distinct times", () => {
    expect(buildFixedTimeSchedule(["9:00", "09:00"])).toEqual({
      type: "fixed_time",
      timeOfDay: "09:00",
    });
    expect(buildFixedTimeSchedule(["14:37", "7:37", "07:37"])).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(buildFixedTimeSchedule(["14:37", "7:37"], [5, 1, 5])).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
      weekdays: [1, 5],
    });
    expect(buildFixedTimeSchedule(["07:37", "14:37"], [0, 1, 2, 3, 4, 5, 6])).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(buildFixedTimeSchedule(["07:37", "14:37"], [])).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(buildFixedTimeSchedule([])).toBeNull();
    expect(buildFixedTimeSchedule(["07:37", "bad"])).toBeNull();
    expect(buildFixedTimeSchedule(["07:37", "14:37"], [-1])).toBeNull();
    expect(buildFixedTimeSchedule(["07:37", "14:37"], [7])).toBeNull();
    expect(normalizeFixedWeekdays([1.5])).toBeNull();
  });

  it("extracts times and manages draft rows with a minimum of one row", () => {
    const single = { type: "fixed_time" as const, timeOfDay: "6:00", weekdays: [2] };
    const multi = {
      type: "fixed_times" as const,
      timesOfDay: ["14:37", "7:37"],
      weekdays: [1, 2, 3, 4, 5],
    };
    expect(isFixedTimeSchedule(single)).toBe(true);
    expect(isFixedTimeSchedule(multi)).toBe(true);
    expect(isFixedTimeSchedule({ type: "interval", everyMs: 60_000 })).toBe(false);
    expect(fixedScheduleTimesOfDay(single)).toEqual(["6:00"]);
    expect(fixedScheduleTimesOfDay(multi)).toEqual(["14:37", "7:37"]);

    const split = splitFixedScheduleTimes(multi);
    expect(split.timeOfDay).toBe("07:37");
    expect(split.extraTimesOfDay.map((row) => row.value)).toEqual(["14:37"]);

    const updated = updateFixedTimeRow(split.timeOfDay, split.extraTimesOfDay, 1, "15:00");
    expect(draftFixedTimes(updated.timeOfDay, updated.extraTimesOfDay)).toEqual(["07:37", "15:00"]);

    const afterRemoveFirst = removeFixedTimeRow(updated.timeOfDay, updated.extraTimesOfDay, 0);
    expect(afterRemoveFirst).toEqual({ timeOfDay: "15:00", extraTimesOfDay: [] });

    // Removing the last remaining row is a no-op.
    expect(
      removeFixedTimeRow(afterRemoveFirst.timeOfDay, afterRemoveFirst.extraTimesOfDay, 0),
    ).toEqual({ timeOfDay: "15:00", extraTimesOfDay: [] });

    expect(suggestNextFixedTime(["09:00"])).toBe("10:00");
    expect(suggestNextFixedTime(["09:00", "10:00"])).toBe("11:00");
    expect(suggestNextFixedTime(["23:30"])).toBe("00:30");

    const rowA = createFixedTimeDraftRow("08:00");
    const rowB = createFixedTimeDraftRow("08:00");
    expect(rowA.id).not.toBe(rowB.id);
  });

  it("caps raw times at 1440 without arbitrary product restrictions and scans all day minutes for suggestions", () => {
    expect(MAX_FIXED_TIMES_OF_DAY).toBe(1440);
    const allMinutes = Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, (_, minute) => {
      const hour = String(Math.floor(minute / 60)).padStart(2, "0");
      const min = String(minute % 60).padStart(2, "0");
      return `${hour}:${min}`;
    });
    expect(normalizeFixedTimesOfDay(allMinutes)).toEqual(allMinutes);
    expect(buildFixedTimeSchedule(allMinutes)).toEqual({
      type: "fixed_times",
      timesOfDay: allMinutes,
    });
    expect(hasMultipleDistinctFixedTimes(allMinutes)).toBe(true);

    // 1440 raw duplicate entries still normalize to one fixed_time; 1441 raw entries are rejected.
    const dupesAtCap = Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, () => "09:00");
    expect(normalizeFixedTimesOfDay(dupesAtCap)).toEqual(["09:00"]);
    expect(buildFixedTimeSchedule(dupesAtCap)).toEqual({
      type: "fixed_time",
      timeOfDay: "09:00",
    });
    expect(hasMultipleDistinctFixedTimes(dupesAtCap)).toBe(false);

    const overCap = [...dupesAtCap, "09:00"];
    expect(normalizeFixedTimesOfDay(overCap)).toBeNull();
    expect(buildFixedTimeSchedule(overCap)).toBeNull();
    expect(hasMultipleDistinctFixedTimes(overCap)).toBe(false);

    // Exhaust every hour at :00 and every minute of 09:xx; suggestion still finds an unused minute.
    const exhaustedLocal = [
      ...Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`),
      ...Array.from({ length: 60 }, (_, min) => `09:${String(min).padStart(2, "0")}`),
    ];
    const suggested = suggestNextFixedTime(exhaustedLocal);
    expect(exhaustedLocal).not.toContain(suggested);
    expect(normalizeFixedTimeOfDay(suggested)).toBe(suggested);
  });

  it("treats loading, disconnected, and errored environments as unknown separately from unsupported", () => {
    expect(
      resolveFixedTimesSupport({ connected: true, loaded: false, supportsFixedTimes: undefined }),
    ).toBe("unknown");
    expect(
      resolveFixedTimesSupport({ connected: false, loaded: true, supportsFixedTimes: true }),
    ).toBe("unknown");
    expect(
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: "Request failed",
        supportsFixedTimes: true,
      }),
    ).toBe("unknown");
    expect(
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: "Request failed",
        supportsFixedTimes: undefined,
      }),
    ).toBe("unknown");
    expect(
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: null,
        supportsFixedTimes: undefined,
      }),
    ).toBe("unsupported");
    expect(
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: null,
        supportsFixedTimes: false,
      }),
    ).toBe("unsupported");
    expect(
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: null,
        supportsFixedTimes: true,
      }),
    ).toBe("supported");

    // Save guard blocks unknown without false unsupported rejection, and allows single-time saves.
    expect(evaluateFixedTimesSaveGuard({ type: "fixed_times" }, "unknown")).toBe("block_unknown");
    expect(evaluateFixedTimesSaveGuard({ type: "fixed_times" }, "unsupported")).toBe(
      "reject_unsupported",
    );
    expect(evaluateFixedTimesSaveGuard({ type: "fixed_times" }, "supported")).toBe("allow");
    expect(evaluateFixedTimesSaveGuard({ type: "fixed_time" }, "unknown")).toBe("allow");
    expect(evaluateFixedTimesSaveGuard({ type: "fixed_time" }, "unsupported")).toBe("allow");
    expect(evaluateFixedTimesSaveGuard(null, "unsupported")).toBe("allow");
  });
});

describe("fixed_times contracts and compatibility", () => {
  it("decodes fixed_times in read and upsert unions and rejects empty or invalid lists", () => {
    expect(
      decodeSchedule({ type: "fixed_times", timesOfDay: ["7:37", "14:37"], weekdays: [1, 3] }),
    ).toEqual({
      type: "fixed_times",
      timesOfDay: ["7:37", "14:37"],
      weekdays: [1, 3],
    });
    expect(
      decodeUpsertSchedule({
        type: "fixed_times",
        timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      }),
    ).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
    });
    expect(() => decodeUpsertSchedule({ type: "fixed_times", timesOfDay: [] })).toThrow();
    expect(() => decodeUpsertSchedule({ type: "fixed_times", timesOfDay: ["25:00"] })).toThrow();
    expect(() =>
      decodeUpsertSchedule({ type: "fixed_times", timesOfDay: ["07:37"], weekdays: [7] }),
    ).toThrow();

    const maxTimes = Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, () => "07:37");
    expect(decodeUpsertSchedule({ type: "fixed_times", timesOfDay: maxTimes }).type).toBe(
      "fixed_times",
    );
    expect(decodeSchedule({ type: "fixed_times", timesOfDay: maxTimes }).type).toBe("fixed_times");
    expect(() =>
      decodeUpsertSchedule({ type: "fixed_times", timesOfDay: [...maxTimes, "07:37"] }),
    ).toThrow();
    expect(() =>
      decodeSchedule({ type: "fixed_times", timesOfDay: [...maxTimes, "07:37"] }),
    ).toThrow();
  });

  it("decodes supportsFixedTimes on ScheduledTaskListResult and allows older readers to skip fixed_times", () => {
    const baseTask = {
      id: "scheduled-task:single",
      title: "Morning check",
      prompt: "Check logs",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "06:00", weekdays: [2] },
      projectId: "project-1",
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    };
    const multiTask = {
      ...baseTask,
      id: "scheduled-task:multi",
      title: "Twice daily",
      schedule: { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
    };

    const withFlag = decodeListResult({
      tasks: [baseTask, multiTask],
      timeZone: "America/New_York",
      supportsFixedTimes: true,
    });
    expect(withFlag.supportsFixedTimes).toBe(true);
    expect(withFlag.tasks).toHaveLength(2);

    const withoutFlag = decodeListResult({ tasks: [baseTask] });
    expect(withoutFlag.supportsFixedTimes).toBeUndefined();

    // Simulate an older client whose schedule schema only knows fixed_time (not fixed_times).
    const decodedByOlderReader = decodeLegacyListResult({
      tasks: [baseTask, multiTask],
    });
    expect(decodedByOlderReader.tasks.map((task) => task.id)).toEqual(["scheduled-task:single"]);
  });

  it("accepts fixed_times as object or JSON string in MCP schedule inputs", () => {
    const objectInput = decodeMcpScheduleInput({
      prompt: "Check status",
      schedule: { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
    });
    expect(objectInput.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });

    const jsonInput = decodeMcpSaveInput({
      prompt: "Check status",
      schedule: JSON.stringify({
        type: "fixed_times",
        timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
        weekdays: [1, 2, 3, 4, 5],
      }),
    });
    expect(jsonInput.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      weekdays: [1, 2, 3, 4, 5],
    });

    expect(() =>
      decodeMcpScheduleInput({
        prompt: "Check status",
        schedule: JSON.stringify({ type: "fixed_times", timesOfDay: [] }),
      }),
    ).toThrow();
  });
});
