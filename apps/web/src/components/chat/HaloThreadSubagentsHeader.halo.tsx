import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { formatSubagentEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export type HaloAgentsFilterValue = "active" | "all";

/** Agents opens on Active while the thread has live agents running, otherwise on All. */
export function useHaloAgentsFilter(hasLiveAgents: boolean) {
  return useState<HaloAgentsFilterValue>(() => (hasLiveAgents ? "active" : "all"));
}

/** Active keeps rows that are working or hold a working nested agent. */
export function filterHaloAgentRows<Row extends { readonly subtreeActive: boolean }>(
  rows: ReadonlyArray<Row>,
  filter: HaloAgentsFilterValue,
): ReadonlyArray<Row> {
  return filter === "all" ? rows : rows.filter((row) => row.subtreeActive);
}

/**
 * Header for the Subagents panel matching mobile's ThreadAgentsSheet:
 * - "Orchestrated by <Model · Effort>" card with provider icon
 * - Active / All segmented filter control
 */
export function HaloThreadSubagentsHeader({
  currentThread,
  providersByInstanceId,
  filter,
  onFilterChange,
  activeCount,
  totalCount,
}: {
  readonly currentThread: Pick<OrchestrationV2ThreadShell, "modelSelection"> | null;
  readonly providersByInstanceId: ReadonlyMap<string, ServerProvider>;
  readonly filter: HaloAgentsFilterValue;
  readonly onFilterChange: (value: HaloAgentsFilterValue) => void;
  readonly activeCount: number;
  readonly totalCount: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const selection = currentThread?.modelSelection;
  const provider =
    selection?.instanceId !== undefined
      ? providersByInstanceId.get(selection.instanceId)
      : undefined;

  let orchestratorLabel: string | null = null;
  if (selection !== undefined) {
    const { modelLabel, modelSlug } = resolveSubagentMetadata(
      { model: null, modelSelection: selection, provider },
      messages,
    );
    const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });
    orchestratorLabel = effort ? `${modelLabel} · ${effort}` : modelLabel;
  }

  return (
    <div className="flex flex-col gap-2 border-b border-border/60 px-2.5 py-2.5">
      {orchestratorLabel !== null && provider !== undefined ? (
        <div
          aria-label={gt`Orchestrated by ${{ label: orchestratorLabel }}`}
          className="flex min-w-0 items-center gap-2.5 rounded-lg bg-muted/50 px-2.5 py-2"
        >
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={provider.displayName ?? provider.driver}
            {...(provider.iconUrl !== undefined ? { acpRegistryIconUrl: provider.iconUrl } : {})}
            size="compact"
            iconClassName="size-4"
            className="z-auto"
          />
          <div className="min-w-0 flex-1">
            <div className="text-2xs leading-tight text-muted-foreground">
              <T>Orchestrated by</T>
            </div>
            <div className="truncate text-xs font-medium text-foreground">{orchestratorLabel}</div>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          <T context="agents sheet section">Subagents</T>
        </span>
        <div
          role="tablist"
          aria-label={gt`Filter subagents`}
          className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-2xs"
        >
          {(
            [
              {
                value: "active" as const,
                label: gt({ context: "agents filter" })`Active`,
                count: activeCount,
              },
              {
                value: "all" as const,
                label: gt({ context: "agents filter" })`All`,
                count: totalCount,
              },
            ] as const
          ).map((option) => {
            const selected = filter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onFilterChange(option.value)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-sm px-2 py-0.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                  selected
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{option.label}</span>
                {option.count > 0 ? (
                  <span className="text-3xs tabular-nums opacity-70">{option.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
