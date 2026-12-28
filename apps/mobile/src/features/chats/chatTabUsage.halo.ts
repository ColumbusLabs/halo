import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  remainingPercent,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";

import {
  needsModelHeaderUsageRefresh,
  selectModelHeaderUsageWindow,
} from "../usage/modelHeaderUsage";
import { antigravityQuotaWindow, quotaReadingOutdated } from "../usage/quotaPace";
import {
  collectUsageLimitSections,
  orderUsageLimitSections,
  visibleHttpQuotaAccounts,
  visiblePoolWindows,
} from "../usage/usageLimitsPreferences";
import type { LastOpenedChatModel } from "./lastOpenedChatModel.halo";

const FIVE_HOUR_WINDOW_MINS = 300;
const WEEKLY_WINDOW_MINS = 10_080;
const EMPTY_HIDDEN_WINDOWS: ReadonlySet<string> = new Set();

export interface ChatTabHeaderUsage {
  /** Remaining quota percentage (0-100), matching ThreadHeaderUsageRing. */
  readonly percent: number;
  readonly windowLabel: string;
  readonly driver?: ServerProvider["driver"] | undefined;
}

export interface ChatTabUsageResult {
  readonly usage: ChatTabHeaderUsage | null;
  readonly refreshEnvironmentIds: readonly EnvironmentId[];
}

export interface ChatTabUsagePresentation {
  readonly entry: { readonly target: { readonly label: string } };
  readonly connection: { readonly phase: string };
  readonly serverConfig: {
    readonly providers: readonly ServerProvider[];
    readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
    readonly settings?:
      | {
          readonly defaultModelSelection?: ModelSelection | null | undefined;
          readonly haloModelPresets?:
            | ReadonlyArray<{
                readonly isDefault?: boolean;
                readonly selection: ModelSelection;
              }>
            | null
            | undefined;
        }
      | undefined;
  } | null;
}

export interface ChatTabUsageThread {
  readonly environmentId: EnvironmentId;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
}

export interface SelectChatTabHeaderUsageInput {
  readonly presentations: ReadonlyMap<EnvironmentId, ChatTabUsagePresentation>;
  readonly threads: ReadonlyArray<ChatTabUsageThread>;
  readonly lastOpenedChatModel?: LastOpenedChatModel | null | undefined;
  readonly stickyModelSelection?: ModelSelection | null | undefined;
  readonly preferredEnvironmentId?: EnvironmentId | null | undefined;
  readonly providerOrder?: readonly string[] | undefined;
  readonly hiddenWindows?: ReadonlySet<string> | undefined;
  readonly now: number;
}

function isFiveHourWindow(window: {
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins?: number | undefined;
}): boolean {
  return window.kind === "session" || window.windowDurationMins === FIVE_HOUR_WINDOW_MINS;
}

function isWeeklyWindow(window: {
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins?: number | undefined;
}): boolean {
  return window.kind === "weekly" || window.windowDurationMins === WEEKLY_WINDOW_MINS;
}

function isFiveHourPoolWindow(window: LimitPoolWindow): boolean {
  return (
    window.kind === "session" ||
    window.members.some(
      ({ window: memberWindow }) => memberWindow.windowDurationMins === FIVE_HOUR_WINDOW_MINS,
    )
  );
}

function isWeeklyPoolWindow(window: LimitPoolWindow): boolean {
  return (
    window.kind === "weekly" ||
    window.members.some(
      ({ window: memberWindow }) => memberWindow.windowDurationMins === WEEKLY_WINDOW_MINS,
    )
  );
}

function orderEnvironments(
  presentations: ReadonlyMap<EnvironmentId, ChatTabUsagePresentation>,
  preferredEnvironmentId: EnvironmentId | null | undefined,
) {
  const ordered: Array<{
    readonly environmentId: EnvironmentId;
    readonly presentation: ChatTabUsagePresentation;
  }> = [];
  const seen = new Set<EnvironmentId>();
  const push = (environmentId: EnvironmentId, presentation: ChatTabUsagePresentation) => {
    if (seen.has(environmentId)) return;
    seen.add(environmentId);
    ordered.push({ environmentId, presentation });
  };

  if (preferredEnvironmentId != null) {
    const preferred = presentations.get(preferredEnvironmentId);
    if (preferred) push(preferredEnvironmentId, preferred);
  }
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase === "connected") {
      push(environmentId, presentation);
    }
  }
  for (const [environmentId, presentation] of presentations) {
    push(environmentId, presentation);
  }
  return ordered;
}

function latestThreadSelectionByEnvironment(
  threads: ReadonlyArray<ChatTabUsageThread>,
): ReadonlyMap<EnvironmentId, ModelSelection> {
  const latest = new Map<
    EnvironmentId,
    { readonly timestamp: number; readonly selection: ModelSelection }
  >();
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.modelSelection == null) continue;
    const timestamp = Date.parse(thread.updatedAt ?? thread.createdAt ?? "") || 0;
    const existing = latest.get(thread.environmentId);
    if (!existing || timestamp > existing.timestamp) {
      latest.set(thread.environmentId, { timestamp, selection: thread.modelSelection });
    }
  }
  return new Map([...latest].map(([environmentId, entry]) => [environmentId, entry.selection]));
}

/**
 * Resolves the single usage ring percentage and background refresh targets for the mobile Chats tab:
 * starts with the last opened chat's model so leaving a chat keeps its provider, then checks the
 * active/recent model on the primary environment (then ordered environments with threads),
 * and falls back across ordered subscription limit sections when no model-specific window is ready.
 */
export function selectChatTabHeaderUsage(input: SelectChatTabHeaderUsageInput): ChatTabUsageResult {
  const lastOpened = input.lastOpenedChatModel;
  const ordered = orderEnvironments(
    input.presentations,
    lastOpened?.environmentId ?? input.preferredEnvironmentId,
  );
  const latestThreadSelections = latestThreadSelectionByEnvironment(input.threads);
  const refreshIds = new Set<EnvironmentId>();

  for (let index = 0; index < ordered.length; index += 1) {
    const env = ordered[index];
    if (!env) continue;
    if (index > 0 && !latestThreadSelections.has(env.environmentId)) continue;

    const serverConfig = env.presentation.serverConfig;
    const providers = serverConfig?.providers;
    if (!serverConfig || !providers || providers.length === 0) continue;

    const providerIds = new Set(providers.map((provider) => provider.instanceId));
    const candidates = [
      lastOpened?.environmentId === env.environmentId ? lastOpened : null,
      input.stickyModelSelection ?? null,
      latestThreadSelections.get(env.environmentId) ?? null,
      serverConfig.settings?.haloModelPresets?.find((preset) => preset.isDefault)?.selection ??
        null,
      serverConfig.settings?.defaultModelSelection ?? null,
    ];
    const candidate = candidates.find(
      (entry): entry is ModelSelection => entry !== null && providerIds.has(entry.instanceId),
    );
    if (!candidate) continue;

    const lookupOptions = {
      usageLimitSources: serverConfig.usageLimitSources,
      hiddenWindows: input.hiddenWindows,
    };
    const usage = selectModelHeaderUsageWindow(providers, candidate, input.now, lookupOptions);
    const needsRefresh = needsModelHeaderUsageRefresh(
      providers,
      candidate,
      input.now,
      lookupOptions,
    );
    const isConnected = env.presentation.connection.phase === "connected";

    if (usage !== null) {
      return {
        usage,
        refreshEnvironmentIds: needsRefresh && isConnected ? [env.environmentId] : [],
      };
    }

    if (needsRefresh && isConnected) {
      refreshIds.add(env.environmentId);
    }
  }

  const hidden = input.hiddenWindows ?? EMPTY_HIDDEN_WINDOWS;
  const pools = collectLimitPools(collectLimitAccounts(input.presentations), input.now);
  const quotaSources = collectHttpQuotaSources(input.presentations);
  const sections = orderUsageLimitSections(
    collectUsageLimitSections(pools, quotaSources),
    input.providerOrder,
  );

  const addConnectedRefreshIds = () => {
    for (const env of ordered) {
      if (env.presentation.connection.phase === "connected") {
        refreshIds.add(env.environmentId);
      }
    }
  };

  for (const section of sections) {
    if (section.kind === "pool") {
      const visible = visiblePoolWindows(section.driver, section.windows, hidden);
      const fresh = visible.filter((window) =>
        window.members.some(
          ({ account, window: memberWindow }) =>
            !quotaReadingOutdated(
              memberWindow,
              account.limits.checkedAt,
              input.now,
              account.limits.unavailable?.reason === "probeFailed",
            ),
        ),
      );
      const picked = fresh.find(isFiveHourPoolWindow) ?? fresh.find(isWeeklyPoolWindow) ?? fresh[0];
      if (picked) {
        if (fresh.length < visible.length) {
          addConnectedRefreshIds();
        }
        return {
          usage: {
            percent: picked.remainingPercent,
            windowLabel: picked.label,
            driver: section.driver,
          },
          refreshEnvironmentIds: [...refreshIds],
        };
      }
      continue;
    }

    const accounts = visibleHttpQuotaAccounts(section.source, hidden);
    const failed = Boolean(section.source.error);
    const normalizedWindows = accounts.flatMap((account) =>
      account.windows.map((window) => antigravityQuotaWindow(window, section.isAntigravity)),
    );
    const fresh = normalizedWindows.filter(
      (normalized) =>
        !quotaReadingOutdated(normalized, section.source.checkedAt, input.now, failed),
    );
    const picked = fresh.find(isFiveHourWindow) ?? fresh.find(isWeeklyWindow) ?? fresh[0];
    if (picked) {
      if (fresh.length < normalizedWindows.length) {
        addConnectedRefreshIds();
      }
      return {
        usage: {
          percent: remainingPercent(picked),
          windowLabel: picked.label,
          driver: section.isAntigravity ? ProviderDriverKind.make("antigravity") : undefined,
        },
        refreshEnvironmentIds: [...refreshIds],
      };
    }
  }

  addConnectedRefreshIds();
  return {
    usage: null,
    refreshEnvironmentIds: [...refreshIds],
  };
}
