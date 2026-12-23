import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "halo:usage-limits-preferences:v1";
const FIVE_HOUR_WINDOW_MINS = 300;
const FIVE_HOUR_LABEL_RE = /(?:\b5\s*[- ]?\s*(?:h|hr|hours?)\b|\bfive[\s-]*hours?\b)/i;

const HaloUsageLimitsPreferencesSchema = Schema.Struct({
  providerOrder: Schema.Array(Schema.String),
  hiddenWindows: Schema.Array(Schema.String),
});

export type HaloUsageLimitsPreferences = typeof HaloUsageLimitsPreferencesSchema.Type;

export const DEFAULT_HALO_USAGE_LIMITS_PREFERENCES: HaloUsageLimitsPreferences = {
  providerOrder: [],
  hiddenWindows: [],
};

export function useHaloUsageLimitsPreferences() {
  return useLocalStorage(
    STORAGE_KEY,
    DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
    HaloUsageLimitsPreferencesSchema,
  );
}

export function haloUsageWindowPreferenceKey(providerInstanceId: string, rowKey: string): string {
  return `${providerInstanceId}::${rowKey}`;
}

export function haloHttpQuotaWindowPreferenceKey(
  providerInstanceId: string,
  sourceId: string,
  accountId: string,
  windowId: string,
): string {
  return haloUsageWindowPreferenceKey(
    providerInstanceId,
    JSON.stringify([sourceId, accountId, windowId]),
  );
}

export function isFiveHourUsageWindow(window: {
  readonly id?: string | undefined;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly windowDurationMins?: number | undefined;
}): boolean {
  return (
    window.kind === "session" ||
    window.windowDurationMins === FIVE_HOUR_WINDOW_MINS ||
    FIVE_HOUR_LABEL_RE.test(`${window.id ?? ""} ${window.label}`)
  );
}

export function orderHaloUsageProviders<
  T extends { readonly provider: { readonly instanceId: string } },
>(cards: readonly T[], providerOrder: readonly string[]): T[] {
  if (providerOrder.length === 0) return [...cards];
  const rank = new Map<string, number>();
  for (let index = 0; index < providerOrder.length; index += 1) {
    const id = providerOrder[index];
    if (id !== undefined && !rank.has(id)) {
      rank.set(id, index);
    }
  }
  return cards
    .map((card, originalIndex) => ({
      card,
      originalIndex,
      orderIndex: rank.get(card.provider.instanceId) ?? Number.POSITIVE_INFINITY,
    }))
    .toSorted(
      (left, right) =>
        left.orderIndex - right.orderIndex || left.originalIndex - right.originalIndex,
    )
    .map((entry) => entry.card);
}

export function moveHaloUsageProviderOrder(
  visibleInstanceIds: readonly string[],
  savedOrder: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= visibleInstanceIds.length ||
    toIndex >= visibleInstanceIds.length ||
    fromIndex === toIndex
  ) {
    return [...(savedOrder.length > 0 ? savedOrder : visibleInstanceIds)];
  }
  const reorderedVisible = [...visibleInstanceIds];
  const [moved] = reorderedVisible.splice(fromIndex, 1);
  if (moved === undefined) {
    return [...(savedOrder.length > 0 ? savedOrder : visibleInstanceIds)];
  }
  reorderedVisible.splice(toIndex, 0, moved);

  // Reorder visible providers within their slots in the saved list so disconnected providers keep their positions.
  const visibleSet = new Set(reorderedVisible);
  const baseOrder = [...savedOrder, ...visibleInstanceIds.filter((id) => !savedOrder.includes(id))];
  const nextOrder = [...baseOrder];
  let visibleCursor = 0;
  for (let index = 0; index < nextOrder.length; index += 1) {
    if (visibleSet.has(nextOrder[index]!)) {
      nextOrder[index] = reorderedVisible[visibleCursor]!;
      visibleCursor += 1;
    }
  }
  return nextOrder;
}

export function setHaloUsageWindowHidden(
  hiddenWindows: readonly string[],
  windowKey: string,
  hidden: boolean,
): string[] {
  const next = new Set(hiddenWindows);
  if (hidden) next.add(windowKey);
  else next.delete(windowKey);
  return [...next];
}

export function setHaloFiveHourWindowsHidden(
  hiddenWindows: readonly string[],
  cards: ReadonlyArray<{
    readonly provider: { readonly instanceId: string };
    readonly rows: ReadonlyArray<{ readonly key: string; readonly isFiveHour: boolean }>;
  }>,
  hidden: boolean,
): string[] {
  const next = new Set(hiddenWindows);
  for (const card of cards) {
    for (const row of card.rows) {
      if (!row.isFiveHour) continue;
      const key = haloUsageWindowPreferenceKey(card.provider.instanceId, row.key);
      if (hidden) next.add(key);
      else next.delete(key);
    }
  }
  return [...next];
}

export function haloFiveHourVisibilitySummary(
  hiddenSet: ReadonlySet<string>,
  cards: ReadonlyArray<{
    readonly provider: { readonly instanceId: string };
    readonly rows: ReadonlyArray<{ readonly key: string; readonly isFiveHour: boolean }>;
  }>,
): { readonly hasFiveHour: boolean; readonly anyVisible: boolean } {
  let hasFiveHour = false;
  let anyVisible = false;
  for (const card of cards) {
    for (const row of card.rows) {
      if (!row.isFiveHour) continue;
      hasFiveHour = true;
      if (!hiddenSet.has(haloUsageWindowPreferenceKey(card.provider.instanceId, row.key))) {
        anyVisible = true;
      }
    }
  }
  return { hasFiveHour, anyVisible };
}

export function isHaloUsageLimitsCustomized(prefs: HaloUsageLimitsPreferences): boolean {
  return prefs.providerOrder.length > 0 || prefs.hiddenWindows.length > 0;
}
