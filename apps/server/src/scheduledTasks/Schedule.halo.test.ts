import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  isSameSchedule,
  makeSlotCorrections,
  nextScheduledRunAt,
  resolveDueFixedTimeSlot,
} from "./Schedule.ts";

const ny = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
  millisecond = 0,
) =>
  DateTime.makeZonedUnsafe(
    { year, month, day, hour, minute, second, millisecond },
    { timeZone: "America/New_York", adjustForTimeZone: true },
  );

const formatLocalParts = (value: DateTime.DateTime | null) => {
  if (value === null) return null;
  const parts = DateTime.toParts(value);
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    weekDay: parts.weekDay,
    hour: parts.hour,
    minute: parts.minute,
  };
};

describe("multi-fixed-time schedule calculation", () => {
  it("steps through daily 07:37 and 14:37 in America/New_York", () => {
    const schedule = { type: "fixed_times", timesOfDay: ["07:37", "14:37"] } as const;
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 7, 36)))).toEqual({
      year: 2026,
      month: 7,
      day: 1,
      weekDay: 3,
      hour: 7,
      minute: 37,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 7, 37)))).toEqual({
      year: 2026,
      month: 7,
      day: 1,
      weekDay: 3,
      hour: 14,
      minute: 37,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 14, 37)))).toEqual({
      year: 2026,
      month: 7,
      day: 2,
      weekDay: 4,
      hour: 7,
      minute: 37,
    });
  });

  it("steps through daily 05:00/11:00/17:00/23:00 across midnight", () => {
    const schedule = {
      type: "fixed_times",
      timesOfDay: ["23:00", "05:00", "17:00", "11:00"],
    } as const;
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 4, 59)))).toMatchObject({
      day: 1,
      hour: 5,
      minute: 0,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 5, 0)))).toMatchObject({
      day: 1,
      hour: 11,
      minute: 0,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 11, 0)))).toMatchObject({
      day: 1,
      hour: 17,
      minute: 0,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 17, 0)))).toMatchObject({
      day: 1,
      hour: 23,
      minute: 0,
    });
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 1, 23, 0)))).toMatchObject({
      day: 2,
      hour: 5,
      minute: 0,
    });
  });

  it("keeps separate Tuesday 06:00 and 08:00 single-time schedules independent", () => {
    const tuesdaySix = { type: "fixed_time", timeOfDay: "06:00", weekdays: [2] } as const;
    const tuesdayEight = { type: "fixed_time", timeOfDay: "08:00", weekdays: [2] } as const;
    // Monday 2026-07-06 20:00 -> Tuesday 2026-07-07
    const from = ny(2026, 7, 6, 20, 0);
    expect(formatLocalParts(nextScheduledRunAt(tuesdaySix, from))).toEqual({
      year: 2026,
      month: 7,
      day: 7,
      weekDay: 2,
      hour: 6,
      minute: 0,
    });
    expect(formatLocalParts(nextScheduledRunAt(tuesdayEight, from))).toEqual({
      year: 2026,
      month: 7,
      day: 7,
      weekDay: 2,
      hour: 8,
      minute: 0,
    });
    expect(isSameSchedule(tuesdaySix, tuesdayEight)).toBe(false);
  });

  it("handles midnight crossings with weekday filters", () => {
    const schedule = {
      type: "fixed_times",
      timesOfDay: ["00:05", "23:55"],
      weekdays: [1, 2, 3, 4, 5],
    } as const;
    // Friday 2026-07-03 23:56 skips Saturday and Sunday to Monday 00:05.
    expect(formatLocalParts(nextScheduledRunAt(schedule, ny(2026, 7, 3, 23, 56)))).toEqual({
      year: 2026,
      month: 7,
      day: 6,
      weekDay: 1,
      hour: 0,
      minute: 5,
    });
  });

  it("picks the true earliest instant across a DST spring-forward gap", () => {
    // 2026-03-08 in America/New_York: 02:00 jumps to 03:00 EDT.
    // 02:30 resolves to 03:30 EDT (07:30Z), which is AFTER 03:15 EDT (07:15Z).
    const schedule = { type: "fixed_times", timesOfDay: ["02:30", "03:15"] } as const;
    const fromBeforeGap = DateTime.makeZonedUnsafe("2026-03-08T06:00:00.000Z", {
      timeZone: "America/New_York",
    });
    const first = nextScheduledRunAt(schedule, fromBeforeGap);
    expect(first ? DateTime.formatIso(first) : null).toBe("2026-03-08T07:15:00.000Z");

    const second = first ? nextScheduledRunAt(schedule, first) : null;
    expect(second ? DateTime.formatIso(second) : null).toBe("2026-03-08T07:30:00.000Z");
  });

  it("runs a repeated fall-back time once and advances to the later time", () => {
    // 2026-11-01 in America/New_York: 01:30 occurs at 05:30Z (EDT) and 06:30Z (EST).
    const schedule = { type: "fixed_times", timesOfDay: ["01:30", "02:30"] } as const;
    const first = nextScheduledRunAt(
      schedule,
      DateTime.makeZonedUnsafe("2026-11-01T05:00:00.000Z", { timeZone: "America/New_York" }),
    );
    expect(first ? DateTime.formatIso(first) : null).toBe("2026-11-01T05:30:00.000Z");

    // One minute after the first 01:30 EDT, skip the repeated 01:30 EST and pick 02:30 EST (07:30Z).
    const second = nextScheduledRunAt(
      schedule,
      DateTime.makeZonedUnsafe("2026-11-01T05:31:00.000Z", { timeZone: "America/New_York" }),
    );
    expect(second ? DateTime.formatIso(second) : null).toBe("2026-11-01T07:30:00.000Z");

    const third = nextScheduledRunAt(
      schedule,
      DateTime.makeZonedUnsafe("2026-11-01T07:30:00.000Z", { timeZone: "America/New_York" }),
    );
    expect(third ? DateTime.formatIso(third) : null).toBe("2026-11-02T06:30:00.000Z");
  });

  it("compares fixed_time and fixed_times schedules canonically", () => {
    expect(
      isSameSchedule(
        { type: "fixed_times", timesOfDay: ["14:37", "7:37", "14:37"], weekdays: [5, 1] },
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"], weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "9:00" },
        { type: "fixed_times", timesOfDay: ["09:00", "9:00"], weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
        { type: "fixed_times", timesOfDay: ["07:37", "14:38"] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"], weekdays: [1, 2] },
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"], weekdays: [1, 3] },
      ),
    ).toBe(false);
  });

  it("selects the latest eligible slot in the inclusive ten-minute window", () => {
    const schedule = { type: "fixed_times", timesOfDay: ["09:00", "09:05"] } as const;
    const dueNine = ny(2026, 7, 1, 9, 0);
    const dueNineOhFive = ny(2026, 7, 1, 9, 5);

    // Exact 10-minute boundary is inclusive.
    expect(isMissedFixedTimeRun(schedule, dueNine, ny(2026, 7, 1, 9, 10, 0, 0))).toBe(false);
    expect(isMissedFixedTimeRun(schedule, dueNine, ny(2026, 7, 1, 9, 10, 0, 1))).toBe(true);

    // At 09:02, only 09:00 is eligible.
    expect(currentFixedTimeSlot(schedule, ny(2026, 7, 1, 9, 2))).toEqual(dueNine);
    expect(resolveDueFixedTimeSlot(schedule, dueNine, ny(2026, 7, 1, 9, 2))).toEqual(dueNine);

    // At 09:07, stored dueAt (09:00) is still within grace, but 09:05 is the latest eligible slot.
    expect(currentFixedTimeSlot(schedule, ny(2026, 7, 1, 9, 7))).toEqual(dueNineOhFive);
    expect(resolveDueFixedTimeSlot(schedule, dueNine, ny(2026, 7, 1, 9, 7))).toEqual(dueNineOhFive);

    // At 09:12, 09:00 is missed (>10m), while 09:05 is still eligible (7m).
    expect(currentFixedTimeSlot(schedule, ny(2026, 7, 1, 9, 12))).toEqual(dueNineOhFive);
    expect(resolveDueFixedTimeSlot(schedule, dueNine, ny(2026, 7, 1, 9, 12))).toEqual(
      dueNineOhFive,
    );

    // At 09:15:00.000, 09:05 is exactly 10m old (still eligible); 1ms later both are missed.
    expect(currentFixedTimeSlot(schedule, ny(2026, 7, 1, 9, 15, 0, 0))).toEqual(dueNineOhFive);
    expect(currentFixedTimeSlot(schedule, ny(2026, 7, 1, 9, 15, 0, 1))).toBeNull();
    expect(resolveDueFixedTimeSlot(schedule, dueNine, ny(2026, 7, 1, 9, 15, 0, 1))).toBeNull();

    // Single fixed_time keeps its stored dueAt while inside grace (even from another zone).
    const single = { type: "fixed_time", timeOfDay: "09:00" } as const;
    const foreignDue = ny(2026, 7, 1, 8, 30);
    expect(resolveDueFixedTimeSlot(single, foreignDue, ny(2026, 7, 1, 8, 35))).toEqual(foreignDue);
  });

  it("does not run a slot again after the clock steps back past it", () => {
    const schedule = { type: "fixed_times", timesOfDay: ["07:37", "14:37"] } as const;
    const ranAt = ny(2026, 7, 1, 14, 37, 2);
    const corrected = makeSlotCorrections().correct(
      "twice-daily",
      schedule,
      ny(2026, 7, 2, 7, 37),
      ny(2026, 7, 1, 13, 0),
      ranAt,
      ranAt,
    );
    expect(corrected).toBeNull();
  });
});
