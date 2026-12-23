import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, GaugeIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  filterHaloUsageCards,
  haloUsageProviders,
  haloUsageReadingsOutdated,
  haloUsageReserve,
  haloUsageTone,
  type HaloUsageRow,
} from "../chat/haloThreadUsageRows.halo";
import {
  DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
  haloFiveHourVisibilitySummary,
  isHaloUsageLimitsCustomized,
  orderHaloUsageProviders,
  useHaloUsageLimitsPreferences,
} from "../chat/haloUsageLimitsPreferences.halo";
import { useHaloThreadUsageRefresh } from "../chat/haloThreadUsageRefresh.halo";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  HaloUsageLimitsCustomizePopover,
  haloUsageProviderDisplayName,
} from "../usage/HaloUsageLimitsSection.halo";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../usage/usageProviders";

const TRIGGER_RING_SIZE = 22;
const TRIGGER_RING_STROKE = 2.2;
const TRIGGER_RING_RADIUS = (TRIGGER_RING_SIZE - TRIGGER_RING_STROKE) / 2;
const TRIGGER_RING_LENGTH = 2 * Math.PI * TRIGGER_RING_RADIUS;

const CARD_RING_SIZE = 24;
const CARD_RING_STROKE = 2.4;
const CARD_RING_RADIUS = (CARD_RING_SIZE - CARD_RING_STROKE) / 2;
const CARD_RING_LENGTH = 2 * Math.PI * CARD_RING_RADIUS;

const DRIVER_ORDER = PROVIDER_ORDER.map((kind) => PROVIDER_PRESENTATION[kind].driverKind);
const EMPTY_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider> | null>(null);
const EMPTY_CONFIG_ATOM = Atom.make<ServerConfig | null>(null);
const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

function presentationColorOf(driver: ServerProvider["driver"]): string {
  const kind = PROVIDER_ORDER.find((entry) => PROVIDER_PRESENTATION[entry].driverKind === driver);
  return kind ? PROVIDER_PRESENTATION[kind].color : "var(--primary)";
}

/**
 * Compact sidebar Usage Ring trigger mirroring mobile's header usage ring.
 *
 * Reads live provider limits even when no thread is open, shares customization preferences
 * with `HaloThreadUsageCard` and `/usage`, and links directly to `/usage`.
 */
export function HaloSidebarUsageRing({ className }: { readonly className?: string | undefined }) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const connectedEnvironments = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const environmentId: EnvironmentId | null =
    connectedEnvironments.find((env) => env.environmentId === primaryEnvironmentId)
      ?.environmentId ??
    connectedEnvironments[0]?.environmentId ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  return <HaloSidebarUsageRingInner environmentId={environmentId} className={className} />;
}

function HaloSidebarUsageRingInner({
  environmentId,
  className,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useHaloUsageLimitsPreferences();

  const providers =
    useAtomValue(
      environmentId === null
        ? EMPTY_PROVIDERS_ATOM
        : serverEnvironment.providersValueAtom(environmentId),
    ) ?? EMPTY_SERVER_PROVIDERS;
  const serverConfig = useAtomValue(
    environmentId === null ? EMPTY_CONFIG_ATOM : serverEnvironment.configValueAtom(environmentId),
  );
  const sources = serverConfig?.usageLimitSources ?? EMPTY_SOURCES;

  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const usageInput = { currentInstanceId: null, model: null, providers, sources, now };
  const allCards = haloUsageProviders({ ...usageInput, driverOrder: DRIVER_ORDER });
  const visibleCards = filterHaloUsageCards(allCards, prefs);
  const orderedAllCards = orderHaloUsageProviders(allCards, prefs.providerOrder);
  const hiddenSet = new Set(prefs.hiddenWindows);
  const customized = isHaloUsageLimitsCustomized(prefs);
  const fiveHour = haloFiveHourVisibilitySummary(hiddenSet, allCards);
  const outdated = environmentId !== null && haloUsageReadingsOutdated(usageInput);

  const fallbackEnvId = (environmentId ?? "none") as EnvironmentId;
  const usageRefresh = useHaloThreadUsageRefresh(fallbackEnvId, () =>
    environmentId === null
      ? Promise.resolve()
      : refreshProviders({ environmentId, input: { limitsOnly: true, fresh: true } }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refreshes outdated limits from the server against the clock.
  useEffect(() => {
    if (!outdated || environmentId === null) return;
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
      true,
    );
  }, [environmentId, outdated, refreshProviders]);

  const primaryCard = visibleCards[0] ?? null;
  const primaryColor = primaryCard
    ? presentationColorOf(primaryCard.provider.driver)
    : "var(--primary)";
  const primaryTone = primaryCard ? haloUsageTone(primaryCard.ringRow.remaining) : null;
  const triggerAriaLabel = primaryCard
    ? gt`Usage limits (${{ provider: haloUsageProviderDisplayName(primaryCard.provider) }}: ${{ left: primaryCard.ringRow.remaining }}% left)`
    : gt`Usage limits`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            className={cn("relative [-webkit-app-region:no-drag]", className)}
          />
        }
        aria-label={triggerAriaLabel}
        title={triggerAriaLabel}
      >
        {primaryCard ? (
          <span className="relative flex items-center justify-center">
            <svg
              width={TRIGGER_RING_SIZE}
              height={TRIGGER_RING_SIZE}
              viewBox={`0 0 ${TRIGGER_RING_SIZE} ${TRIGGER_RING_SIZE}`}
              aria-hidden
              className="-rotate-90"
            >
              <circle
                cx={TRIGGER_RING_SIZE / 2}
                cy={TRIGGER_RING_SIZE / 2}
                r={TRIGGER_RING_RADIUS}
                fill="none"
                strokeWidth={TRIGGER_RING_STROKE}
                className="stroke-muted-foreground/25"
              />
              {primaryCard.ringRow.remaining > 0 ? (
                <circle
                  cx={TRIGGER_RING_SIZE / 2}
                  cy={TRIGGER_RING_SIZE / 2}
                  r={TRIGGER_RING_RADIUS}
                  fill="none"
                  strokeWidth={TRIGGER_RING_STROKE}
                  strokeLinecap="round"
                  strokeDasharray={TRIGGER_RING_LENGTH}
                  strokeDashoffset={TRIGGER_RING_LENGTH * (1 - primaryCard.ringRow.remaining / 100)}
                  className={cn(
                    primaryTone === "danger" && "stroke-error",
                    primaryTone === "warning" && "stroke-warning",
                  )}
                  style={primaryTone === null ? { stroke: primaryColor } : undefined}
                />
              ) : null}
            </svg>
            <span
              aria-hidden
              className="absolute text-4xs leading-none font-bold tabular-nums text-foreground"
            >
              {primaryCard.ringRow.remaining}
            </span>
          </span>
        ) : (
          <GaugeIcon className="size-4 text-muted-foreground" aria-hidden />
        )}
      </PopoverTrigger>
      <PopoverPopup align="end" side="bottom" width="sm" padding="compact" className="w-76">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <PopoverTitle>{gt`Usage limits`}</PopoverTitle>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Refresh usage`}
                disabled={environmentId === null || usageRefresh.refreshing}
                onClick={usageRefresh.refresh}
              >
                <RefreshIcon refreshing={usageRefresh.refreshing} />
              </Button>
              {allCards.length > 0 ? (
                <HaloUsageLimitsCustomizePopover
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

          {visibleCards.length > 0 ? (
            <div className="flex max-h-80 flex-col gap-3 overflow-y-auto pr-0.5">
              {visibleCards.map(({ provider, rows, ringRow, checkedAt }) => (
                <SidebarUsageProviderCard
                  key={provider.instanceId}
                  provider={provider}
                  ringRow={ringRow}
                  rows={rows}
                  checkedAt={checkedAt}
                  now={now}
                />
              ))}
            </div>
          ) : allCards.length > 0 ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs text-muted-foreground">
              <span>{gt`All limits are hidden`}</span>
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={() => setPrefs(DEFAULT_HALO_USAGE_LIMITS_PREFERENCES)}
              >
                {gt`Reset to defaults`}
              </Button>
            </div>
          ) : (
            <p className="py-2 text-xs text-muted-foreground">
              {gt`No subscription limits reported yet.`}
            </p>
          )}

          <div className="border-t border-border/60 pt-2">
            <Link
              to="/usage"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span>{gt`Open Usage`}</span>
              <ArrowRightIcon className="size-3.5 shrink-0 opacity-75" aria-hidden />
            </Link>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function SidebarUsageProviderCard({
  provider,
  ringRow,
  rows,
  checkedAt,
  now,
}: {
  readonly provider: ServerProvider;
  readonly ringRow: HaloUsageRow;
  readonly rows: ReadonlyArray<HaloUsageRow>;
  readonly checkedAt: string | null;
  readonly now: number;
}) {
  const gt = useGT();
  const color = presentationColorOf(provider.driver);
  const name = haloUsageProviderDisplayName(provider);
  const updated = useRelativeTimeState(checkedAt);
  const tone = haloUsageTone(ringRow.remaining);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="relative flex shrink-0 items-center justify-center">
          <svg
            width={CARD_RING_SIZE}
            height={CARD_RING_SIZE}
            viewBox={`0 0 ${CARD_RING_SIZE} ${CARD_RING_SIZE}`}
            role="img"
            aria-label={gt`${{ label: ringRow.label }}: ${{ left: ringRow.remaining }}% left`}
            className="-rotate-90"
          >
            <circle
              cx={CARD_RING_SIZE / 2}
              cy={CARD_RING_SIZE / 2}
              r={CARD_RING_RADIUS}
              fill="none"
              strokeWidth={CARD_RING_STROKE}
              className="stroke-muted-foreground/25"
            />
            {ringRow.remaining > 0 ? (
              <circle
                cx={CARD_RING_SIZE / 2}
                cy={CARD_RING_SIZE / 2}
                r={CARD_RING_RADIUS}
                fill="none"
                strokeWidth={CARD_RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={CARD_RING_LENGTH}
                strokeDashoffset={CARD_RING_LENGTH * (1 - ringRow.remaining / 100)}
                className={cn(
                  tone === "danger" && "stroke-error",
                  tone === "warning" && "stroke-warning",
                )}
                style={tone === null ? { stroke: color } : undefined}
              />
            ) : null}
          </svg>
          <span aria-hidden className="absolute text-3xs font-bold tabular-nums text-foreground">
            {ringRow.remaining}
          </span>
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{name}</span>
        {updated.status === "relative" ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{updated.label}</span>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5 pl-0.5">
        {rows.map((row) => (
          <SidebarUsageWindow key={row.key} row={row} color={color} now={now} />
        ))}
      </div>
    </div>
  );
}

function SidebarUsageWindow({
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

  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <SharedTooltipTrigger
          label={label}
          render={<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" />}
        >
          {label}
        </SharedTooltipTrigger>
        {reset ? (
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{reset}</span>
        ) : null}
        {reserveText ? (
          <span className={cn("shrink-0 text-2xs font-medium tabular-nums", reserveColour)}>
            {reserveText}
          </span>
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
