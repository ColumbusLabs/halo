import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import { paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import {
  haloUsageWindowPreferenceKey,
  isFiveHourUsageWindow,
  orderHaloUsageProviders,
  type HaloUsageLimitsPreferences,
} from "./haloUsageLimitsPreferences.halo";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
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
  readonly isFiveHour: boolean;
}

// As on iPhone: an old reading cannot be compared with a clock that keeps moving.
const FRESH_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60_000;

function haloUsageOutdated(checkedAt: string, now: number): boolean {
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
    isFiveHour: isFiveHourUsageWindow(window),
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
        isFiveHour: isFiveHourUsageWindow({
          id: window.id,
          kind: window.kind,
          label: window.label,
          windowDurationMins: window.members[0]?.window.windowDurationMins,
        }),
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

export interface HaloUsageProviderCard {
  readonly provider: ServerProvider;
  readonly rows: HaloUsageRow[];
  readonly ringRow: HaloUsageRow;
  readonly checkedAt: string | null;
}

interface HaloUsageProvidersInput {
  readonly currentInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}

function resolveProviderUsage(provider: ServerProvider, input: HaloUsageProvidersInput) {
  const { currentInstanceId, model, providers, sources, now } = input;
  const resolved = resolveThreadDetailsLimits(
    provider.instanceId,
    provider.instanceId === currentInstanceId ? model : null,
    providers,
    sources,
    now,
  );
  const rows = haloUsageRows(resolved, resolveThreadHttpQuotas(provider.instanceId, sources), now);
  const checkedAt = resolved?.kind === "instance" ? resolved.limits.checkedAt : null;
  return { rows, checkedAt };
}

/**
 * Whether any enabled provider's reading is too old to compare with the clock, including one whose
 * windows have all reset since and so draws no card.
 */
export function haloUsageReadingsOutdated(input: HaloUsageProvidersInput): boolean {
  return input.providers.some((provider) => {
    if (provider.enabled === false) return false;
    const { checkedAt } = resolveProviderUsage(provider, input);
    return checkedAt !== null && haloUsageOutdated(checkedAt, input.now);
  });
}

/** One card per provider with limits to draw, the thread's own first. */
export function haloUsageProviders(
  input: HaloUsageProvidersInput & { readonly driverOrder: readonly ServerProvider["driver"][] },
): HaloUsageProviderCard[] {
  const { currentInstanceId, providers, driverOrder } = input;
  const cards = providers.flatMap((provider): HaloUsageProviderCard[] => {
    if (provider.enabled === false) return [];
    const { rows, checkedAt } = resolveProviderUsage(provider, input);
    const ringRow = haloUsageRingRow(rows);
    return ringRow ? [{ provider, rows, ringRow, checkedAt }] : [];
  });

  const isCurrent = (provider: ServerProvider) => provider.instanceId === currentInstanceId;
  const rank = (provider: ServerProvider) => {
    const index = driverOrder.indexOf(provider.driver);
    return index < 0 ? driverOrder.length : index;
  };
  const name = (provider: ServerProvider) =>
    provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
  const ordered = cards.toSorted(
    ({ provider: a }, { provider: b }) =>
      Number(isCurrent(b)) - Number(isCurrent(a)) ||
      rank(a) - rank(b) ||
      name(a).localeCompare(name(b)),
  );

  // Two instances signed in to one account spend the same limits.
  const accounts = new Set<string>();
  return ordered.filter(({ provider }) => {
    const { email, workspaceId } = provider.auth;
    if (!email) return true;
    const key = `${provider.driver}|${email.toLowerCase()}|${workspaceId ?? ""}`;
    if (accounts.has(key)) return false;
    accounts.add(key);
    return true;
  });
}

export function filterHaloUsageCards(
  cards: ReadonlyArray<HaloUsageProviderCard>,
  prefs: HaloUsageLimitsPreferences,
): HaloUsageProviderCard[] {
  const ordered = orderHaloUsageProviders(cards, prefs.providerOrder);
  if (prefs.hiddenWindows.length === 0) return ordered;
  const hiddenSet = new Set(prefs.hiddenWindows);
  return ordered.flatMap((card): HaloUsageProviderCard[] => {
    const visibleRows = card.rows.filter(
      (row) => !hiddenSet.has(haloUsageWindowPreferenceKey(card.provider.instanceId, row.key)),
    );
    const ringRow = haloUsageRingRow(visibleRows) ?? visibleRows[0];
    return visibleRows.length > 0 && ringRow ? [{ ...card, rows: visibleRows, ringRow }] : [];
  });
}

/** Positive is quota in reserve, negative a deficit. Null when pace is unknown. */
export function haloUsageReserve(row: HaloUsageRow): number | null {
  return row.evenPace === null ? null : row.remaining - row.evenPace;
}

export function haloUsageTone(remaining: number): "danger" | "warning" | null {
  if (remaining <= 10) return "danger";
  return remaining <= 25 ? "warning" : null;
}
