import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerProvider } from "@t3tools/contracts/server";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useEffect } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AnimatedHeight } from "../AnimatedHeight";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { PROVIDER_PRESENTATION, PROVIDER_ORDER } from "../usage/usageProviders";
import {
  filterHaloUsageCards,
  type HaloUsageProviderCard,
  type HaloUsageRow,
  haloUsageProviders,
  haloUsageReadingsOutdated,
  haloUsageReserve,
  haloUsageTone,
} from "./haloThreadUsageRows.halo";
import {
  DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
  type HaloUsageLimitsPreferences,
  haloFiveHourVisibilitySummary,
  haloUsageWindowPreferenceKey,
  isHaloUsageLimitsCustomized,
  moveHaloUsageProviderOrder,
  orderHaloUsageProviders,
  setHaloFiveHourWindowsHidden,
  setHaloUsageWindowHidden,
  useHaloUsageLimitsPreferences,
} from "./haloUsageLimitsPreferences.halo";
import { useHaloThreadUsageRefresh } from "./haloThreadUsageRefresh.halo";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsUsage, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import { resolveThreadDetailsLimits, resolveThreadHttpQuotas } from "./ThreadDetailsUsage.logic";

const RING_SIZE = 24;
const RING_STROKE = 2.4;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const DRIVER_ORDER = PROVIDER_ORDER.map((kind) => PROVIDER_PRESENTATION[kind].driverKind);

function presentationOf(driver: ServerProvider["driver"]) {
  const kind = PROVIDER_ORDER.find((entry) => PROVIDER_PRESENTATION[entry].driverKind === driver);
  return kind ? PROVIDER_PRESENTATION[kind] : null;
}

function providerDisplayName(provider: ServerProvider): string {
  const presentation = presentationOf(provider.driver);
  return (
    provider.displayName ??
    presentation?.label ??
    PROVIDER_DISPLAY_NAMES[provider.driver] ??
    provider.driver
  );
}

/** The mobile usage card, sized for the thread details card and pinned under its blocks. */
export function HaloThreadUsageCard({
  environmentId,
  cwd,
  usage,
  density: _density,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly usage: ThreadDetailsUsageInput;
  readonly density?: "full" | "compact" | "essential";
}) {
  const gt = useGT();
  const [prefs, setPrefs] = useHaloUsageLimitsPreferences();
  const { providerInstanceId, model, sources } = usage;
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const usageInput = { currentInstanceId: providerInstanceId, model, providers, sources, now };
  const allCards = haloUsageProviders({ ...usageInput, driverOrder: DRIVER_ORDER });
  const visibleCards = filterHaloUsageCards(allCards, prefs);
  const orderedAllCards = orderHaloUsageProviders(allCards, prefs.providerOrder);
  const hiddenSet = new Set(prefs.hiddenWindows);
  const customized = isHaloUsageLimitsCustomized(prefs);
  const fiveHour = haloFiveHourVisibilitySummary(hiddenSet, allCards);
  const outdated = haloUsageReadingsOutdated(usageInput);
  const usageRefresh = useHaloThreadUsageRefresh(environmentId, () =>
    refreshProviders({ environmentId, input: { limitsOnly: true, fresh: true } }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to read outdated limits again, so the card can compare them with the clock
  useEffect(() => {
    if (!outdated) return;
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
      true,
    );
  }, [environmentId, outdated, refreshProviders]);

  // The thread's provider keeps the plain block when it draws no card: it explains limits that
  // need permission or could not be read.
  const currentFallback =
    !allCards.some((card) => card.provider.instanceId === providerInstanceId) &&
    (resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now) !== null ||
      resolveThreadHttpQuotas(providerInstanceId, sources).length > 0);
  const hasBody = allCards.length > 0 || currentFallback;

  return (
    // Counts as card content, so "Choose what to show" stays away while usage is up.
    <div
      data-thread-details-block
      data-halo-thread-usage
      className="border-border/65 [div:has([data-thread-details-block]>*)~&]:border-t"
    >
      <AnimatedHeight>
        <div className="flex flex-col gap-1.5">
          <div
            className={cn("flex items-center justify-between gap-2 px-3 pt-2", !hasBody && "pb-2")}
          >
            <Link
              to="/usage"
              className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
            >
              <span>{gt`Usage`}</span>
              <ChevronRightIcon className="size-3 shrink-0 opacity-70" aria-hidden />
            </Link>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Refresh usage`}
                disabled={usageRefresh.refreshing}
                onClick={usageRefresh.refresh}
              >
                <RefreshIcon refreshing={usageRefresh.refreshing} />
              </Button>
              {allCards.length > 0 ? (
                <UsageLimitsFilterPopover
                  allCards={allCards}
                  orderedAllCards={orderedAllCards}
                  hiddenSet={hiddenSet}
                  customized={customized}
                  fiveHour={fiveHour}
                  onChange={setPrefs}
                />
              ) : null}
            </div>
          </div>
          {visibleCards.map(({ provider, rows, ringRow, checkedAt }) => (
            <UsageCard
              key={provider.instanceId}
              headingId={`thread-details-usage-heading-${provider.instanceId}`}
              provider={provider}
              ringRow={ringRow}
              rows={rows}
              checkedAt={checkedAt}
              now={now}
            />
          ))}
          {allCards.length > 0 && visibleCards.length === 0 && !currentFallback ? (
            <div className="flex items-center justify-between gap-2 px-4 py-2 text-xs text-muted-foreground">
              <span>{gt`All limits are hidden`}</span>
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={() => setPrefs(DEFAULT_HALO_USAGE_LIMITS_PREFERENCES)}
              >
                {gt`Reset to defaults`}
              </Button>
            </div>
          ) : null}
          {currentFallback ? (
            <ThreadDetailsUsage {...usage} environmentId={environmentId} cwd={cwd} />
          ) : null}
        </div>
      </AnimatedHeight>
    </div>
  );
}

function UsageLimitsFilterPopover({
  allCards,
  orderedAllCards,
  hiddenSet,
  customized,
  fiveHour,
  onChange,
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
}) {
  const gt = useGT();
  const orderedInstanceIds = orderedAllCards.map((entry) => entry.provider.instanceId);
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost-muted" size="icon-xs" />}
        aria-label={gt`Customize limits`}
      >
        <SlidersHorizontalIcon />
        {customized ? (
          <span aria-hidden className="bg-primary absolute top-1 right-1 size-1.5 rounded-full" />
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
          <div className="flex flex-col gap-2">
            {orderedAllCards.map((card, index) => {
              const name = providerDisplayName(card.provider);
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

function UsageCard({
  headingId,
  provider,
  ringRow,
  rows,
  checkedAt,
  now,
}: {
  readonly headingId: string;
  readonly provider: ServerProvider;
  readonly ringRow: HaloUsageRow;
  readonly rows: ReadonlyArray<HaloUsageRow>;
  readonly checkedAt: string | null;
  readonly now: number;
}) {
  const gt = useGT();
  const presentation = presentationOf(provider.driver);
  const color = presentation?.color ?? "var(--primary)";
  const name = providerDisplayName(provider);
  const updated = useRelativeTimeState(checkedAt);
  return (
    <ThreadDetailsSection
      headingId={headingId}
      title={gt`Usage limits`}
      showHeading={false}
      separated={false}
    >
      <Link
        to="/usage"
        className="flex items-center gap-2.5 rounded-lg px-2.5 py-0.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
      >
        <UsageRing remaining={ringRow.remaining} color={color} label={ringRow.label} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{name}</span>
        {updated.status === "relative" ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {gt`Updated ${{ time: updated.label }}`}
          </span>
        ) : null}
      </Link>
      {rows.length > 0 ? (
        <div className="mt-1 flex flex-col gap-1.5 px-2.5">
          {rows.map((row) => (
            <UsageWindow key={row.key} row={row} color={color} now={now} />
          ))}
        </div>
      ) : null}
    </ThreadDetailsSection>
  );
}

function UsageRing({
  remaining,
  color,
  label,
}: {
  readonly remaining: number;
  readonly color: string;
  readonly label: string;
}) {
  const gt = useGT();
  const tone = haloUsageTone(remaining);
  return (
    <span className="relative flex shrink-0 items-center justify-center">
      <svg
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        role="img"
        aria-label={gt`${{ label }}: ${{ left: remaining }}% left`}
        className="-rotate-90"
      >
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          strokeWidth={RING_STROKE}
          className="stroke-muted-foreground/25"
        />
        {remaining > 0 ? (
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_LENGTH}
            strokeDashoffset={RING_LENGTH * (1 - remaining / 100)}
            className={cn(
              tone === "danger" && "stroke-error",
              tone === "warning" && "stroke-warning",
            )}
            style={tone === null ? { stroke: color } : undefined}
          />
        ) : null}
      </svg>
      <span aria-hidden className="absolute text-3xs font-bold tabular-nums text-foreground">
        {remaining}
      </span>
    </span>
  );
}

function UsageWindow({
  row,
  color,
  now,
}: {
  readonly row: HaloUsageRow;
  readonly color: string;
  readonly now: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const tone = haloUsageTone(row.remaining);
  const displayed = usageLimitDisplayPercent(row.remaining, showUsed);
  const value = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left: row.remaining }}% left`;
  const valueColour =
    tone === "danger"
      ? "text-error-foreground"
      : tone === "warning"
        ? "text-warning-foreground"
        : "text-foreground";
  const label = row.accountLabel ? `${row.label} · ${row.accountLabel}` : row.label;
  const reserve = haloUsageReserve(row);
  const reserveTitle =
    reserve === null
      ? null
      : reserve > 0
        ? gt`${{ percent: reserve }}% in reserve`
        : reserve < 0
          ? gt`${{ percent: -reserve }}% deficit`
          : gt`On pace`;
  const reserveText =
    reserve === null
      ? null
      : reserve > 0
        ? gt`+${{ percent: reserve }}%`
        : reserve < 0
          ? gt`−${{ percent: -reserve }}%`
          : gt`On pace`;
  const reserveColour =
    reserve !== null && reserve > 0
      ? "text-success-foreground"
      : reserve !== null && reserve < 0
        ? "text-warning-foreground"
        : "text-muted-foreground";
  const reset =
    row.resetsAt !== null && row.resetsAt > now ? formatDuration(row.resetsAt - now, m) : null;
  const resetTitle =
    reset === null
      ? null
      : row.restores === null
        ? gt`Resets in ${{ duration: reset }}`
        : gt`+${{ percent: row.restores }}% in ${{ duration: reset }}`;
  const resetText = reset === null ? null : row.restores === null ? reset : resetTitle;
  return (
    <div className="flex flex-col gap-1" data-halo-usage-window>
      <div className="flex min-w-0 items-baseline gap-2">
        <SharedTooltipTrigger
          label={label}
          render={<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" />}
        >
          {label}
        </SharedTooltipTrigger>
        {resetText !== null && resetTitle !== null ? (
          <SharedTooltipTrigger
            label={resetTitle}
            render={
              <span
                aria-label={resetTitle}
                className="shrink-0 text-2xs tabular-nums text-muted-foreground"
              />
            }
          >
            {resetText}
          </SharedTooltipTrigger>
        ) : null}
        {reserveText !== null && reserveTitle !== null ? (
          <SharedTooltipTrigger
            label={reserveTitle}
            render={
              <span
                aria-label={reserveTitle}
                className={cn("shrink-0 text-2xs font-medium tabular-nums", reserveColour)}
              />
            }
          >
            {reserveText}
          </SharedTooltipTrigger>
        ) : null}
        <span className={cn("shrink-0 text-xs font-semibold tabular-nums", valueColour)}>
          {value}
        </span>
      </div>
      <span aria-hidden className="relative h-1 rounded-full bg-muted-foreground/20">
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            tone === "danger" && "bg-error",
            tone === "warning" && "bg-warning",
          )}
          style={{ width: `${displayed}%`, ...(tone === null ? { backgroundColor: color } : {}) }}
        />
        {row.evenPace === null ? null : (
          <span
            data-halo-usage-pace
            className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
            style={{
              left: `clamp(1px, ${usageLimitDisplayPercent(row.evenPace, showUsed)}%, calc(100% - 1px))`,
            }}
          />
        )}
      </span>
    </div>
  );
}
