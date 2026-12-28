import type {
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskFixedTimesSchedule,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
} from "./scheduledTask.ts";

const TIME_OF_DAY_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** All distinct HH:MM wall-clock minutes in a 24-hour day (00:00..23:59). */
export const MAX_FIXED_TIMES_OF_DAY = 24 * 60;

export type FixedTimeSchedule = ScheduledTaskFixedTimeSchedule | ScheduledTaskFixedTimesSchedule;

export type FixedTimesSupportState = "supported" | "unsupported" | "unknown";

export type FixedTimesSaveGuard = "allow" | "block_unknown" | "reject_unsupported";

/**
 * Distinguishes unknown/loading/error/disconnected environments from environments
 * that have explicitly loaded without advertising `supportsFixedTimes`.
 */
export function resolveFixedTimesSupport(input: {
  readonly connected?: boolean;
  readonly loaded: boolean;
  readonly error?: unknown;
  readonly supportsFixedTimes: boolean | undefined;
}): FixedTimesSupportState {
  if (input.connected === false || !input.loaded || input.error != null) {
    return "unknown";
  }
  return input.supportsFixedTimes === true ? "supported" : "unsupported";
}

/**
 * Decides whether saving `schedule` can proceed given the environment's fixed-times support.
 * - `allow`: single-time or non-fixed_times schedule, or fixed_times on a supported server.
 * - `block_unknown`: fixed_times while capability is loading/disconnected/errored (no false alert).
 * - `reject_unsupported`: fixed_times on a server that explicitly loaded without support.
 */
export function evaluateFixedTimesSaveGuard(
  schedule: Pick<ScheduledTaskUpsertSchedule, "type"> | null,
  support: FixedTimesSupportState,
): FixedTimesSaveGuard {
  if (schedule?.type !== "fixed_times") return "allow";
  if (support === "supported") return "allow";
  if (support === "unsupported") return "reject_unsupported";
  return "block_unknown";
}

function parseFixedTimeOfDay(
  value: string,
): { readonly hour: number; readonly minute: number } | null {
  const match = TIME_OF_DAY_PATTERN.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** Validates H:MM or HH:MM and returns a zero-padded HH:MM string, or null if invalid. */
export function normalizeFixedTimeOfDay(value: string): string | null {
  const parsed = parseFixedTimeOfDay(value);
  if (parsed === null) return null;
  return `${String(parsed.hour).padStart(2, "0")}:${String(parsed.minute).padStart(2, "0")}`;
}

/**
 * Validates every entry, pads to HH:MM, deduplicates, and sorts chronologically.
 * Returns null when the list is empty, exceeds 1440 raw entries, or contains any invalid entry.
 */
export function normalizeFixedTimesOfDay(
  values: ReadonlyArray<string>,
): ReadonlyArray<string> | null {
  if (values.length === 0 || values.length > MAX_FIXED_TIMES_OF_DAY) return null;
  const unique = new Set<string>();
  for (const raw of values) {
    const normalized = normalizeFixedTimeOfDay(raw);
    if (normalized === null) return null;
    unique.add(normalized);
  }
  return Array.from(unique).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** True when the given raw times are valid and resolve to at least two distinct HH:MM slots. */
export function hasMultipleDistinctFixedTimes(values: ReadonlyArray<string>): boolean {
  const normalized = normalizeFixedTimesOfDay(values);
  return normalized !== null && normalized.length > 1;
}

/**
 * Normalizes optional weekdays (0..6). Returns undefined for every day (undefined, empty, or all 7),
 * a sorted unique array for a subset, or null if any weekday is invalid.
 */
export function normalizeFixedWeekdays(
  weekdays: ReadonlyArray<number> | undefined,
): ReadonlyArray<number> | undefined | null {
  if (weekdays === undefined || weekdays.length === 0) return undefined;
  const unique = new Set<number>();
  for (const day of weekdays) {
    if (!Number.isInteger(day) || day < 0 || day > 6) return null;
    unique.add(day);
  }
  if (unique.size === 7) return undefined;
  return Array.from(unique).sort((left, right) => left - right);
}

/**
 * Builds a canonical fixed-time schedule from one or more H:MM / HH:MM values.
 * Emits `fixed_time` when only one distinct time remains, or `fixed_times` for two or more.
 */
export function buildFixedTimeSchedule(
  timesOfDay: ReadonlyArray<string>,
  weekdays?: ReadonlyArray<number>,
): FixedTimeSchedule | null {
  const normalizedTimes = normalizeFixedTimesOfDay(timesOfDay);
  if (normalizedTimes === null) return null;
  const normalizedWeekdays = normalizeFixedWeekdays(weekdays);
  if (normalizedWeekdays === null) return null;
  const first = normalizedTimes[0];
  if (first === undefined) return null;
  if (normalizedTimes.length === 1) {
    return {
      type: "fixed_time",
      timeOfDay: first,
      ...(normalizedWeekdays === undefined ? {} : { weekdays: normalizedWeekdays }),
    };
  }
  return {
    type: "fixed_times",
    timesOfDay: normalizedTimes,
    ...(normalizedWeekdays === undefined ? {} : { weekdays: normalizedWeekdays }),
  };
}

export function isFixedTimeSchedule(
  schedule: ScheduledTaskSchedule,
): schedule is FixedTimeSchedule {
  return schedule.type === "fixed_time" || schedule.type === "fixed_times";
}

export function fixedScheduleTimesOfDay(
  schedule: ScheduledTaskSchedule,
): ReadonlyArray<string> | null {
  if (schedule.type === "fixed_time") return [schedule.timeOfDay];
  if (schedule.type === "fixed_times") return schedule.timesOfDay;
  return null;
}

/** One extra editable time row in a client schedule draft; id is UI-only and never sent over RPC. */
export interface FixedTimeDraftRow {
  readonly id: string;
  readonly value: string;
}

let lastFixedTimeDraftRowId = 0;

export function createFixedTimeDraftRow(value: string): FixedTimeDraftRow {
  return { id: `fixed-time-${++lastFixedTimeDraftRowId}`, value };
}

export function draftFixedTimes(
  timeOfDay: string,
  extraTimesOfDay?: ReadonlyArray<FixedTimeDraftRow>,
): ReadonlyArray<string> {
  return [timeOfDay, ...(extraTimesOfDay ?? []).map((row) => row.value)];
}

export function splitFixedScheduleTimes(schedule: ScheduledTaskSchedule): {
  readonly timeOfDay: string;
  readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
} {
  if (schedule.type === "fixed_time") {
    return {
      timeOfDay: normalizeFixedTimeOfDay(schedule.timeOfDay) ?? schedule.timeOfDay.padStart(5, "0"),
      extraTimesOfDay: [],
    };
  }
  if (schedule.type === "fixed_times") {
    const times =
      normalizeFixedTimesOfDay(schedule.timesOfDay) ??
      schedule.timesOfDay.map((value) => value.padStart(5, "0"));
    return {
      timeOfDay: times[0] ?? "09:00",
      // Stable ids let a live update of the task compare equal and keep its rows mounted.
      extraTimesOfDay: times
        .slice(1)
        .map((value, index) => ({ id: `saved-fixed-time-${index}`, value })),
    };
  }
  return { timeOfDay: "09:00", extraTimesOfDay: [] };
}

export function updateFixedTimeRow(
  timeOfDay: string,
  extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow> | undefined,
  index: number,
  value: string,
): {
  readonly timeOfDay: string;
  readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
} {
  const extras = extraTimesOfDay ?? [];
  if (index === 0) return { timeOfDay: value, extraTimesOfDay: extras };
  if (index > 0 && index <= extras.length) {
    return {
      timeOfDay,
      extraTimesOfDay: extras.map((row, at) => (at === index - 1 ? { ...row, value } : row)),
    };
  }
  return { timeOfDay, extraTimesOfDay: extras };
}

/** Removes a time row while always keeping at least one row. */
export function removeFixedTimeRow(
  timeOfDay: string,
  extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow> | undefined,
  index: number,
): {
  readonly timeOfDay: string;
  readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
} {
  const extras = extraTimesOfDay ?? [];
  if (extras.length === 0) return { timeOfDay, extraTimesOfDay: extras };
  if (index === 0) {
    const [first, ...rest] = extras;
    return { timeOfDay: first?.value ?? timeOfDay, extraTimesOfDay: rest };
  }
  if (index > 0 && index <= extras.length) {
    return {
      timeOfDay,
      extraTimesOfDay: extras.filter((_, at) => at !== index - 1),
    };
  }
  return { timeOfDay, extraTimesOfDay: extras };
}

/** Suggests a valid HH:MM not already present, advancing by hour from the last valid time. */
export function suggestNextFixedTime(existingTimes: ReadonlyArray<string>): string {
  const used = new Set<string>();
  let base: { readonly hour: number; readonly minute: number } = { hour: 9, minute: 0 };
  for (const raw of existingTimes) {
    const parsed = parseFixedTimeOfDay(raw);
    const normalized = normalizeFixedTimeOfDay(raw);
    if (parsed !== null && normalized !== null) {
      used.add(normalized);
      base = parsed;
    }
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  for (let offset = 1; offset <= 23; offset += 1) {
    const candidate = `${pad((base.hour + offset) % 24)}:${pad(base.minute)}`;
    if (!used.has(candidate)) return candidate;
  }
  for (let minuteOffset = 1; minuteOffset < 60; minuteOffset += 1) {
    const candidate = `${pad(base.hour)}:${pad((base.minute + minuteOffset) % 60)}`;
    if (!used.has(candidate)) return candidate;
  }
  const startMinute = base.hour * 60 + base.minute;
  for (let offset = 1; offset < MAX_FIXED_TIMES_OF_DAY; offset += 1) {
    const total = (startMinute + offset) % MAX_FIXED_TIMES_OF_DAY;
    const candidate = `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
    if (!used.has(candidate)) return candidate;
  }
  return "12:00";
}
