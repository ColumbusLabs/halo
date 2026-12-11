import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import {
  type EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
} from "@t3tools/contracts";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useEffect } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AnimatedHeight } from "../AnimatedHeight";
import { PROVIDER_PRESENTATION, PROVIDER_ORDER } from "../usage/usageProviders";
import {
  type HaloUsageRow,
  haloUsageOutdated,
  haloUsageProviders,
  haloUsageReserve,
  haloUsageTone,
} from "./haloThreadUsageRows.halo";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsUsage, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import { resolveThreadDetailsLimits, resolveThreadHttpQuotas } from "./ThreadDetailsUsage.logic";

const RING_SIZE = 30;
const RING_STROKE = 2.6;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const DRIVER_ORDER = PROVIDER_ORDER.map((kind) => PROVIDER_PRESENTATION[kind].driverKind);

function presentationOf(driver: ServerProvider["driver"]) {
  const kind = PROVIDER_ORDER.find((entry) => PROVIDER_PRESENTATION[entry].driverKind === driver);
  return kind ? PROVIDER_PRESENTATION[kind] : null;
}

/** The mobile usage card, sized for the thread details card and pinned under its blocks. */
export function HaloThreadUsageCard({
  environmentId,
  usage,
  density,
}: {
  readonly environmentId: EnvironmentId;
  readonly usage: ThreadDetailsUsageInput;
  readonly density: "full" | "compact" | "essential";
}) {
  const { providerInstanceId, model, providers, sources } = usage;
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const cards = haloUsageProviders({
    currentInstanceId: providerInstanceId,
    model,
    providers,
    sources,
    now,
    driverOrder: DRIVER_ORDER,
  });
  const outdated = cards.some(
    (card) => card.checkedAt !== null && haloUsageOutdated(card.checkedAt, now),
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to read outdated limits again, so the card can compare them with the clock
  useEffect(() => {
    if (!outdated) return;
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
      true,
    );
  }, [environmentId, outdated, refreshProviders]);

  if (
    cards.length === 0 &&
    !resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now) &&
    resolveThreadHttpQuotas(providerInstanceId, sources).length === 0
  ) {
    return null;
  }

  return (
    // Counts as card content, so "Choose what to show" stays away while usage is up.
    <div
      data-thread-details-block
      data-halo-thread-usage
      className="border-border/65 [div:has([data-thread-details-block]:not(:empty))~&]:border-t"
    >
      <AnimatedHeight>
        {cards.length > 0 ? (
          <div className="flex flex-col gap-2">
            {cards.map(({ provider, rows, ringRow, checkedAt }, index) => (
              <UsageCard
                key={provider.instanceId}
                headingId={
                  index === 0
                    ? "thread-details-usage-heading"
                    : `thread-details-usage-heading-${index}`
                }
                provider={provider}
                ringRow={ringRow}
                rows={density === "full" ? rows : density === "compact" ? [ringRow] : []}
                checkedAt={checkedAt}
                now={now}
              />
            ))}
          </div>
        ) : (
          // Limits that need permission, or could not be read, keep the plain block.
          <ThreadDetailsUsage {...usage} environmentId={environmentId} />
        )}
      </AnimatedHeight>
    </div>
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
  const name =
    provider.displayName ??
    presentation?.label ??
    PROVIDER_DISPLAY_NAMES[provider.driver] ??
    provider.driver;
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
        className="flex items-center gap-2.5 rounded-lg px-2.5 py-1 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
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
        <div className="mt-1.5 flex flex-col gap-2.5 px-2.5">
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
  const reserve = haloUsageReserve(row);
  const reset =
    row.resetsAt !== null && row.resetsAt > now ? formatDuration(row.resetsAt - now, m) : null;
  return (
    <div className="flex flex-col gap-1" data-halo-usage-window>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {row.accountLabel ? `${row.label} · ${row.accountLabel}` : row.label}
        </span>
        <span
          className={cn(
            "shrink-0 text-xs font-semibold tabular-nums",
            tone === "danger"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {value}
        </span>
      </div>
      <span aria-hidden className="relative h-1.5 rounded-full bg-muted-foreground/20">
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
      {reserve !== null || reset !== null ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-2xs">
          <span
            className={cn(
              "font-medium",
              reserve !== null && reserve > 0
                ? "text-success-foreground"
                : reserve !== null && reserve < 0
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
            )}
          >
            {reserve === null
              ? null
              : reserve > 0
                ? gt`${{ percent: reserve }}% in reserve`
                : reserve < 0
                  ? gt`${{ percent: -reserve }}% deficit`
                  : gt`On pace`}
          </span>
          {reset !== null ? (
            <span className="tabular-nums text-muted-foreground">
              {row.restores === null
                ? gt`Resets in ${{ duration: reset }}`
                : gt`+${{ percent: row.restores }}% in ${{ duration: reset }}`}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
