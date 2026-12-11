import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import {
  nextPoolReset,
  type resolveThreadHttpQuotas,
  type ThreadDetailsLimits,
} from "./ThreadDetailsUsage.logic";

export interface HaloUsageRow {
  readonly key: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly accountLabel: string | null;
  readonly remaining: number;
  /** The share that would remain at an even pace. Null when the reading cannot be compared. */
  readonly evenPace: number | null;
  /** The next reset, in epoch milliseconds. Null once passed or when unknown. */
  readonly resetsAt: number | null;
  /** Share a pool of accounts gets back at that reset. Null for a single account. */
  readonly restores: number | null;
  /** The window reset after this reading, so its share no longer holds. */
  readonly expired: boolean;
}

// As on iPhone: an old reading cannot be compared with a clock that keeps moving.
const FRESH_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60_000;

export function haloUsageOutdated(checkedAt: string, now: number): boolean {
  const checked = Date.parse(checkedAt);
  return !Number.isFinite(checked) || checked > now + CLOCK_SKEW_MS || now - checked > FRESH_MS;
}

function windowRow(
  window: ServerProviderUsageWindow,
  now: number,
  options: { key: string; accountLabel: string | null; outdated: boolean },
): HaloUsageRow {
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const expired = reset <= now;
  const length = (window.windowDurationMins ?? 0) * 60_000;
  const comparable = !options.outdated && !expired && reset - now <= length + CLOCK_SKEW_MS;
  return {
    key: options.key,
    kind: window.kind,
    label: window.label,
    accountLabel: options.accountLabel,
    remaining: remainingPercent(window),
    evenPace: comparable ? paceRemainingPercent(window, now) : null,
    resetsAt: Number.isFinite(reset) && !expired ? reset : null,
    restores: null,
    expired,
  };
}

/**
 * The rows the card draws. Empty when there are no windows to draw, including limits that wait
 * for permission to be read; the plain usage block explains those.
 */
export function haloUsageRows(
  resolved: ThreadDetailsLimits | null,
  quotas: ReturnType<typeof resolveThreadHttpQuotas>,
  now: number,
): HaloUsageRow[] {
  if (resolved?.kind === "instance" && resolved.limits.needsUsageAccess) return [];
  const quotaRows = quotas.map(({ key, accountLabel, window }) =>
    windowRow(window, now, { key, accountLabel, outdated: false }),
  );
  if (resolved === null) return quotaRows;
  if (resolved.kind === "instance") {
    if (limitsNotice(resolved.limits) !== null) return quotaRows;
    const outdated = haloUsageOutdated(resolved.limits.checkedAt, now);
    return [
      ...resolved.limits.windows.map((window) =>
        windowRow(window, now, { key: window.id, accountLabel: null, outdated }),
      ),
      ...quotaRows,
    ];
  }
  return [
    ...resolved.windows.map((window) => {
      const next = nextPoolReset(window, now);
      return {
        key: window.id,
        kind: window.kind,
        label: window.label,
        accountLabel: null,
        remaining: window.remainingPercent,
        evenPace: window.paceRemainingPercent,
        resetsAt: next?.at ?? null,
        restores: next && window.members.length > 1 ? next.restoresPercent : null,
        expired: false,
      };
    }),
    ...quotaRows,
  ];
}

/**
 * The window the ring shows, in iPhone's order: five hours, then the week, then whatever is first.
 * A window that has reset since its reading is skipped, as on iPhone.
 */
export function haloUsageRingRow(rows: ReadonlyArray<HaloUsageRow>): HaloUsageRow | undefined {
  const current = rows.filter((row) => !row.expired);
  return (
    current.find((row) => row.kind === "session") ??
    current.find((row) => row.kind === "weekly") ??
    current[0]
  );
}

/** Positive is quota in reserve, negative a deficit. Null when pace is unknown. */
export function haloUsageReserve(row: HaloUsageRow): number | null {
  return row.evenPace === null ? null : row.remaining - row.evenPace;
}

export function haloUsageTone(remaining: number): "danger" | "warning" | null {
  if (remaining <= 10) return "danger";
  return remaining <= 25 ? "warning" : null;
}
