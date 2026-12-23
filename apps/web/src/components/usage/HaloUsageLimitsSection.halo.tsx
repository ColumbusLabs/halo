import { useAtomValue } from "@effect/atom-react";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, SlidersHorizontalIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import {
  filterHaloUsageCards,
  haloUsageProviders,
  type HaloUsageProviderCard,
} from "../chat/haloThreadUsageRows.halo";
import {
  DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
  haloFiveHourVisibilitySummary,
  haloHttpQuotaWindowPreferenceKey,
  haloUsageWindowPreferenceKey,
  isHaloUsageLimitsCustomized,
  moveHaloUsageProviderOrder,
  orderHaloUsageProviders,
  setHaloFiveHourWindowsHidden,
  setHaloUsageWindowHidden,
  useHaloUsageLimitsPreferences,
  type HaloUsageLimitsPreferences,
} from "../chat/haloUsageLimitsPreferences.halo";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";

const DRIVER_ORDER = PROVIDER_ORDER.map((kind) => PROVIDER_PRESENTATION[kind].driverKind);

export function haloUsageProviderDisplayName(provider: ServerProvider): string {
  const kind = PROVIDER_ORDER.find(
    (entry) => PROVIDER_PRESENTATION[entry].driverKind === provider.driver,
  );
  const presentation = kind ? PROVIDER_PRESENTATION[kind] : null;
  return (
    provider.displayName ??
    presentation?.label ??
    PROVIDER_DISPLAY_NAMES[provider.driver] ??
    provider.driver
  );
}

/** Shared "Customize limits" popover used by `/usage` and the sidebar usage ring popover. */
export function HaloUsageLimitsCustomizePopover({
  allCards,
  orderedAllCards,
  hiddenSet,
  customized,
  fiveHour,
  onChange,
  showLabel = false,
}: {
  readonly allCards: ReadonlyArray<HaloUsageProviderCard>;
  readonly orderedAllCards: ReadonlyArray<HaloUsageProviderCard>;
  readonly hiddenSet: ReadonlySet<string>;
  readonly customized: boolean;
  readonly fiveHour: { readonly hasFiveHour: boolean; readonly anyVisible: boolean };
  readonly onChange: (
    value:
      | HaloUsageLimitsPreferences
      | ((current: HaloUsageLimitsPreferences) => HaloUsageLimitsPreferences),
  ) => void;
  readonly showLabel?: boolean;
}) {
  const gt = useGT();
  const orderedInstanceIds = orderedAllCards.map((entry) => entry.provider.instanceId);
  return (
    <Popover>
      <PopoverTrigger
        render={
          showLabel ? (
            <Button variant="outline" size="xs" className="relative" />
          ) : (
            <Button variant="ghost-muted" size="icon-xs" className="relative" />
          )
        }
        aria-label={gt`Customize limits`}
      >
        <SlidersHorizontalIcon className="size-3.5" aria-hidden />
        {showLabel ? <span>{gt`Customize limits`}</span> : null}
        {customized ? (
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full bg-primary",
              showLabel ? "ms-0.5" : "absolute top-1 right-1",
            )}
          />
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" side="bottom" width="sm" padding="compact">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <PopoverTitle>{gt`Customize limits`}</PopoverTitle>
            {customized ? (
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={() => onChange(DEFAULT_HALO_USAGE_LIMITS_PREFERENCES)}
              >
                {gt`Reset to defaults`}
              </Button>
            ) : null}
          </div>
          {fiveHour.hasFiveHour ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2">
              <span className="min-w-0 text-xs font-medium text-foreground">
                {gt`Show 5-hour limits`}
              </span>
              <Switch
                size="sm"
                aria-label={gt`Show 5-hour limits`}
                checked={fiveHour.anyVisible}
                onCheckedChange={(checked) =>
                  onChange((cur) => ({
                    ...cur,
                    hiddenWindows: setHaloFiveHourWindowsHidden(
                      cur.hiddenWindows,
                      allCards,
                      !checked,
                    ),
                  }))
                }
              />
            </div>
          ) : null}
          <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
            {orderedAllCards.map((card, index) => {
              const name = haloUsageProviderDisplayName(card.provider);
              const visibleCount = card.rows.filter(
                (row) =>
                  !hiddenSet.has(haloUsageWindowPreferenceKey(card.provider.instanceId, row.key)),
              ).length;
              return (
                <div
                  key={card.provider.instanceId}
                  className="overflow-hidden rounded-md border border-border/60"
                >
                  <div className="flex items-center justify-between gap-2 bg-muted/20 px-2.5 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">{name}</div>
                      <div className="text-2xs text-muted-foreground">
                        {visibleCount === 0
                          ? gt`Hidden`
                          : visibleCount === card.rows.length
                            ? gt`All limits shown`
                            : gt`${{ visible: visibleCount }} of ${{ total: card.rows.length }} shown`}
                      </div>
                    </div>
                    {orderedAllCards.length > 1 ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          disabled={index === 0}
                          aria-label={gt`Move ${{ provider: name }} up`}
                          onClick={() =>
                            onChange((cur) => ({
                              ...cur,
                              providerOrder: moveHaloUsageProviderOrder(
                                orderedInstanceIds,
                                cur.providerOrder,
                                index,
                                index - 1,
                              ),
                            }))
                          }
                        >
                          <ChevronUpIcon />
                        </Button>
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          disabled={index === orderedAllCards.length - 1}
                          aria-label={gt`Move ${{ provider: name }} down`}
                          onClick={() =>
                            onChange((cur) => ({
                              ...cur,
                              providerOrder: moveHaloUsageProviderOrder(
                                orderedInstanceIds,
                                cur.providerOrder,
                                index,
                                index + 1,
                              ),
                            }))
                          }
                        >
                          <ChevronDownIcon />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {card.rows.map((row) => {
                    const windowKey = haloUsageWindowPreferenceKey(
                      card.provider.instanceId,
                      row.key,
                    );
                    const visible = !hiddenSet.has(windowKey);
                    const rowLabel = row.accountLabel
                      ? `${row.label} · ${row.accountLabel}`
                      : row.label;
                    return (
                      <div
                        key={row.key}
                        className="flex items-center justify-between gap-2.5 border-t border-border/50 px-2.5 py-1.5"
                      >
                        <span
                          className={cn(
                            "min-w-0 truncate text-xs",
                            visible ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {rowLabel}
                        </span>
                        <Switch
                          size="sm"
                          aria-label={`${name}: ${rowLabel}`}
                          checked={visible}
                          onCheckedChange={(checked) =>
                            onChange((cur) => ({
                              ...cur,
                              hiddenWindows: setHaloUsageWindowHidden(
                                cur.hiddenWindows,
                                windowKey,
                                !checked,
                              ),
                            }))
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

type UsagePresentations = Parameters<typeof UsageLimitsPooled>[0]["presentations"];

/**
 * Pure filter for `/usage`: applies shared `haloUsageLimitsPreferences` across provider instances,
 * pooled hub accounts, and HTTP `quotaAccounts` (using exact per-instance source/account/window
 * keys matching `resolveThreadHttpQuotas` and the Customize popover).
 */
export function filterHaloUsageLimitsPresentations<T extends UsagePresentations>(input: {
  readonly presentations: T;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly prefs: HaloUsageLimitsPreferences;
  readonly now: number;
}): {
  readonly allCards: HaloUsageProviderCard[];
  readonly orderedAllCards: HaloUsageProviderCard[];
  readonly visibleCards: HaloUsageProviderCard[];
  readonly hiddenSet: ReadonlySet<string>;
  readonly selected: UsagePresentations;
} {
  const { presentations, selectedEnvironmentIds, hiddenProviders, prefs, now } = input;
  const hiddenDrivers = new Set<ServerProvider["driver"]>(
    [...hiddenProviders].map((provider) => PROVIDER_PRESENTATION[provider].driverKind),
  );
  const isDriverVisible = (driver: ServerProvider["driver"]) => !hiddenDrivers.has(driver);

  // Build the combined card list across selected environments so Customize limits matches the thread card.
  const cardsByInstance = new Map<string, HaloUsageProviderCard>();
  for (const [id, presentation] of presentations) {
    if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(id)) continue;
    const config = presentation.serverConfig;
    if (config === null) continue;
    const eligibleProviders = config.providers.filter((provider) =>
      isDriverVisible(provider.driver),
    );
    const envCards = haloUsageProviders({
      currentInstanceId: null,
      model: null,
      providers: eligibleProviders,
      sources: config.usageLimitSources ?? [],
      now,
      driverOrder: DRIVER_ORDER,
    });
    for (const card of envCards) {
      if (!cardsByInstance.has(card.provider.instanceId)) {
        cardsByInstance.set(card.provider.instanceId, card);
      }
    }
  }

  const allCards = [...cardsByInstance.values()];
  const orderedAllCards = orderHaloUsageProviders(allCards, prefs.providerOrder);
  const visibleCards = filterHaloUsageCards(allCards, prefs);
  const hiddenSet = new Set(prefs.hiddenWindows);

  const driverRank = new Map<ServerProvider["driver"], number>();
  orderedAllCards.forEach((card, index) => {
    if (!driverRank.has(card.provider.driver)) {
      driverRank.set(card.provider.driver, index);
    }
  });
  const instanceRank = new Map<string, number>(
    orderedAllCards.map((card, index) => [card.provider.instanceId, index]),
  );

  // Collect hidden window IDs per driver as well so pooled external sources follow the same toggles.
  const hiddenWindowIdsByDriver = new Map<ServerProvider["driver"], Set<string>>();
  for (const card of allCards) {
    const set = hiddenWindowIdsByDriver.get(card.provider.driver) ?? new Set<string>();
    for (const row of card.rows) {
      if (hiddenSet.has(haloUsageWindowPreferenceKey(card.provider.instanceId, row.key))) {
        set.add(row.key);
      }
    }
    if (set.size > 0) hiddenWindowIdsByDriver.set(card.provider.driver, set);
  }

  const selected = new Map(
    [...presentations].flatMap(([id, presentation]) => {
      if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(id)) return [];
      const config = presentation.serverConfig;
      if (config === null) return [[id, presentation] as const];

      const providersByInstanceId = new Map(
        config.providers.map((provider) => [provider.instanceId, provider]),
      );

      const filteredProviders = config.providers
        .filter((provider) => isDriverVisible(provider.driver))
        .flatMap((provider): ServerProvider[] => {
          const limits = provider.usageLimits;
          if (!limits || limits.windows.length === 0) return [provider];
          const keptWindows = limits.windows.filter(
            (window) =>
              !hiddenSet.has(haloUsageWindowPreferenceKey(provider.instanceId, window.id)),
          );
          if (keptWindows.length === 0) {
            return [];
          }
          return [{ ...provider, usageLimits: { ...limits, windows: keptWindows } }];
        })
        .toSorted((left, right) => {
          const leftOrder =
            instanceRank.get(left.instanceId) ??
            driverRank.get(left.driver) ??
            Number.POSITIVE_INFINITY;
          const rightOrder =
            instanceRank.get(right.instanceId) ??
            driverRank.get(right.driver) ??
            Number.POSITIVE_INFINITY;
          return leftOrder - rightOrder;
        });

      const filteredSources = config.usageLimitSources?.flatMap((source) => {
        const accounts = source.accounts
          .filter((account) => isDriverVisible(account.driver))
          .flatMap((account) => {
            const limits = account.usageLimits;
            if (!limits || limits.windows.length === 0) return [account];
            const driverHidden = hiddenWindowIdsByDriver.get(account.driver);
            const keptWindows = driverHidden
              ? limits.windows.filter((window) => !driverHidden.has(window.id))
              : limits.windows;
            if (keptWindows.length === 0) return [];
            return [{ ...account, usageLimits: { ...limits, windows: keptWindows } }];
          })
          .toSorted((left, right) => {
            const leftOrder = driverRank.get(left.driver) ?? Number.POSITIVE_INFINITY;
            const rightOrder = driverRank.get(right.driver) ?? Number.POSITIVE_INFINITY;
            return leftOrder - rightOrder;
          });

        const quotaAccounts = source.quotaAccounts?.flatMap((account) => {
          const providerInstanceId = account.providerInstanceId;
          if (providerInstanceId !== undefined) {
            const ownerProvider = providersByInstanceId.get(providerInstanceId);
            if (ownerProvider && !isDriverVisible(ownerProvider.driver)) {
              return [];
            }
          }
          if (account.windows.length === 0) return [account];
          const keptWindows =
            providerInstanceId === undefined
              ? account.windows
              : account.windows.filter(
                  (window) =>
                    !hiddenSet.has(
                      haloHttpQuotaWindowPreferenceKey(
                        providerInstanceId,
                        source.id,
                        account.id,
                        window.id,
                      ),
                    ),
                );
          if (keptWindows.length === 0) return [];
          return [{ ...account, windows: keptWindows }];
        });

        const hadAccounts = source.accounts.length > 0;
        const hadQuotaAccounts = (source.quotaAccounts?.length ?? 0) > 0;
        if (
          (hadAccounts || hadQuotaAccounts) &&
          accounts.length === 0 &&
          (quotaAccounts?.length ?? 0) === 0
        ) {
          return [];
        }
        return [
          {
            ...source,
            accounts,
            ...(quotaAccounts !== undefined ? { quotaAccounts } : {}),
          },
        ];
      });

      return [
        [
          id,
          {
            ...presentation,
            serverConfig: {
              ...config,
              providers: filteredProviders,
              usageLimitSources: filteredSources,
            },
          },
        ] as const,
      ];
    }),
  );

  return { allCards, orderedAllCards, visibleCards, hiddenSet, selected };
}

/**
 * Halo's `/usage` limits wrapper: applies the shared `haloUsageLimitsPreferences`
 * (provider order, hidden windows, and 5-hour toggle) so `/usage`, the sidebar ring,
 * and `HaloThreadUsageCard` stay 100% unified.
 */
export function HaloUsageLimitsSection({
  selectedEnvironmentIds,
  hiddenProviders,
  now,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
}) {
  const gt = useGT();
  const [prefs, setPrefs] = useHaloUsageLimitsPreferences();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { allCards, orderedAllCards, visibleCards, hiddenSet, selected } =
    filterHaloUsageLimitsPresentations({
      presentations,
      selectedEnvironmentIds,
      hiddenProviders,
      prefs,
      now,
    });
  const customized = isHaloUsageLimitsCustomized(prefs);
  const fiveHour = haloFiveHourVisibilitySummary(hiddenSet, allCards);

  return (
    <div className="flex flex-col gap-5">
      {allCards.length > 0 ? (
        <div className="flex items-center justify-end gap-2">
          <HaloUsageLimitsCustomizePopover
            allCards={allCards}
            orderedAllCards={orderedAllCards}
            hiddenSet={hiddenSet}
            customized={customized}
            fiveHour={fiveHour}
            onChange={setPrefs}
            showLabel
          />
        </div>
      ) : null}

      {allCards.length > 0 && visibleCards.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border/60 bg-muted/20 p-4 text-sm text-muted-foreground">
          <p>{gt`All subscription limits are hidden by your display preferences.`}</p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => setPrefs(DEFAULT_HALO_USAGE_LIMITS_PREFERENCES)}
          >
            {gt`Reset to defaults`}
          </Button>
        </div>
      ) : (
        <UsageLimitsPooled presentations={selected} now={now} />
      )}
    </div>
  );
}
