import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import {
  buildMacControlTargets,
  createMacSelectionGuard,
  macCredentialKey,
  macTargetReconnectEnvironmentIds,
  readMacTargetStatus,
  resolveSelectedMacTarget,
  runMacTargetAppAction,
  syncDiscoveredMacAgents,
  type ConnectedMacEnvironmentInput,
  type DiscoveredMacAgentConfig,
  type MacControlTarget,
  type MacTargetKey,
  type MacTargetTransportSource,
} from "@t3tools/client-runtime/halo-mac-control";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HaloMacAppAction,
  HaloMacAppActionResult,
  HaloMacAppId,
  HaloMacStatus,
} from "@t3tools/contracts/haloMacAgent.halo";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import {
  deriveTailscaleMacAgentUrl,
  fetchMacAgentStatus,
  MacAgentRequestError,
  runMacAgentAppAction,
} from "./macAgentApi.halo";
import {
  forgetMacAgentCredentials,
  loadMacAgentRecord,
  macAgentCredentialsAtom,
  saveMacAgentCredentials,
  selectMacTargetKey,
  syncMacAgentCredentials,
  type SavedMacAgentCredentials,
} from "./macAgentStorage.halo";
import { scheduleHaloReconnect } from "./openHaloOnMacLogic.halo";

export { syncDiscoveredMacAgents, type DiscoveredMacAgentConfig };

const POLL_INTERVAL_MS = 2_500;
const isMacAgentRequestError = Schema.is(MacAgentRequestError);

export function collectUrlsForEnvironment(
  catalog: ReturnType<typeof environmentCatalog.catalogValueAtom.read>,
  environmentId: EnvironmentId | null,
): string[] {
  const urls: string[] = [];
  const entries = environmentId
    ? (() => {
        const match = catalog.entries.get(environmentId);
        return match ? [match] : [];
      })()
    : [...catalog.entries.values()];
  for (const entry of entries) {
    if (entry.profile._tag === "Some" && entry.profile.value._tag === "BearerConnectionProfile") {
      urls.push(entry.profile.value.httpBaseUrl);
    }
    for (const alt of entry.alternateRoutes ?? []) {
      if (alt.profile._tag === "Some" && alt.profile.value._tag === "BearerConnectionProfile") {
        urls.push(alt.profile.value.httpBaseUrl);
      }
    }
  }
  return urls;
}

export function describeMacAgentError(error: unknown): string {
  if (isMacAgentRequestError(error)) {
    switch (error.kind) {
      case "unauthorized":
        return m(msg("Mac agent token was rejected. Re-pair the Tailscale agent."));
      case "network":
        return m(msg("Could not reach Mac agent over Tailscale."));
      case "http":
        return m(msg("Mac agent returned an error."));
      case "invalid":
        return m(msg("Mac agent returned an unexpected response."));
    }
  }
  return m(msg("Could not reach Mac agent over Tailscale."));
}

/**
 * Quietly pulls ~/.t3/halo-mac-agent.json credentials from all authorized connected macOS Halo
 * servers into Keychain so the Mac screen keeps working over Tailscale even after Halo Desktop is
 * closed. Preserves manual pairings and forgotten tokens, and rechecks on focus or reconnect.
 */
export function useHaloMacAgentAutoSync(triggerKey = 0): void {
  const connections = useRemoteConnections();
  const connectedKey = useMemo(
    () =>
      connections.connectedEnvironments
        .filter((env) => env.isEnabled && env.connectionState === "connected")
        .map((env) => env.environmentId)
        .sort()
        .join(","),
    [connections.connectedEnvironments],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs paired Mac agent credentials from all authorized connected macOS servers into Keychain.
  useEffect(() => {
    if (!connectedKey || triggerKey < 0) return;
    const connectedIds = connectedKey.split(",") as EnvironmentId[];
    let cancelled = false;

    void loadMacAgentRecord().then(async (record) => {
      if (cancelled || !record) return;
      await syncDiscoveredMacAgents({
        environmentIds: connectedIds,
        canMaintain: (environmentId) =>
          readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope),
        fetchConfig: async (environmentId) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            serverEnvironment.getHaloMacAgentConfig,
            { environmentId, input: {} },
            { reportFailure: false },
          );
          return AsyncResult.isSuccess(result) ? result.value : null;
        },
        syncCredentials: syncMacAgentCredentials,
        isCancelled: () => cancelled,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [connectedKey, triggerKey]);
}

export type MacConnectionSource = MacTargetTransportSource;

export interface MacControlBusyAction {
  readonly appId: HaloMacAppId;
  readonly action: HaloMacAppAction;
}

interface MacStatusReading {
  readonly aborted?: boolean;
  /** Null keeps the last status on screen. */
  readonly status: HaloMacStatus | null;
  readonly source: MacConnectionSource;
  readonly error: string | null;
}

async function readHaloServerStatus(environmentId: EnvironmentId): Promise<HaloMacStatus | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.getHaloMacStatus,
    { environmentId, input: {} },
    { reportFailure: false },
  );
  return AsyncResult.isSuccess(result) ? result.value : null;
}

// The requests live outside the hook because React Compiler skips hooks with `finally`, or
// with `throw` or `??` inside `try`. None of these reject, so the hook can always clear its busy state.
async function readMacStatus(
  credentials: SavedMacAgentCredentials | null,
  environmentId: EnvironmentId | null,
  signal?: AbortSignal,
): Promise<MacStatusReading> {
  try {
    const reading = await readMacTargetStatus({
      credentials,
      connectedEnvironmentId: environmentId,
      signal,
      fetchAgentStatus: fetchMacAgentStatus,
      fetchHaloServerStatus: readHaloServerStatus,
    });
    if (reading.kind === "aborted") {
      return { aborted: true, status: null, source: "unconfigured", error: null };
    }
    if (reading.agentError === null) {
      return { status: reading.status, source: reading.source, error: null };
    }
    if (reading.source === "halo-server") {
      return {
        status: reading.status,
        source: "halo-server",
        error:
          isMacAgentRequestError(reading.agentError) && reading.agentError.kind === "unauthorized"
            ? m(msg("Tailscale Mac agent token was rejected. Showing live data via Halo."))
            : m(msg("Tailscale Mac agent unreachable. Showing live data via Halo.")),
      };
    }
    return {
      status: reading.status,
      source: reading.source,
      error: describeMacAgentError(reading.agentError),
    };
  } catch (error) {
    return { status: null, source: "offline", error: describeMacAgentError(error) };
  }
}

type MacAppActionOutcome =
  | {
      readonly completed: true;
      readonly response: HaloMacAppActionResult;
      readonly source: MacConnectionSource;
    }
  | { readonly completed: false; readonly error: string };

async function runHaloServerAppAction(
  environmentId: EnvironmentId,
  appId: HaloMacAppId,
  action: HaloMacAppAction,
): Promise<HaloMacAppActionResult | null> {
  const rpc = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.runHaloMacAppAction,
    { environmentId, input: { appId, action } },
    { reportFailure: false },
  );
  return AsyncResult.isSuccess(rpc) ? rpc.value : null;
}

async function requestMacAppAction(
  credentials: SavedMacAgentCredentials | null,
  environmentId: EnvironmentId | null,
  appId: HaloMacAppId,
  action: HaloMacAppAction,
): Promise<MacAppActionOutcome> {
  const outcome = await runMacTargetAppAction({
    credentials,
    connectedEnvironmentId: environmentId,
    appId,
    action,
    runAgentAction: runMacAgentAppAction,
    runHaloServerAction: runHaloServerAppAction,
  });
  if (outcome.completed) return outcome;
  if (outcome.reason === "unconfigured") {
    return {
      completed: false,
      error: m(msg("Pair the Tailscale Mac agent first to control apps while Halo is closed.")),
    };
  }
  if (outcome.reason === "halo-unreachable") {
    return {
      completed: false,
      error: m(msg("Could not reach Halo server to control Mac apps.")),
    };
  }
  return {
    completed: false,
    error: isMacAgentRequestError(outcome.error)
      ? describeMacAgentError(outcome.error)
      : outcome.error instanceof Error
        ? outcome.error.message
        : m(msg("Could not run Mac app action.")),
  };
}

async function verifyAndSavePairing(
  next: SavedMacAgentCredentials,
  replaceKey?: MacTargetKey,
): Promise<
  | { readonly ok: true; readonly status: HaloMacStatus; readonly savedKey: MacTargetKey }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const status = await fetchMacAgentStatus(next);
    const saved = await saveMacAgentCredentials(
      {
        ...next,
        label: next.label ?? status.hostname,
        source: "manual",
      },
      { select: true, ...(replaceKey ? { replaceKey } : {}) },
    );
    return { ok: true, status, savedKey: macCredentialKey(saved) };
  } catch (error) {
    return {
      ok: false,
      error: isMacAgentRequestError(error)
        ? describeMacAgentError(error)
        : m(msg("Could not save settings")),
    };
  }
}

export function useMacControl() {
  const isFocused = useIsFocused();
  const [syncEpoch, setSyncEpoch] = useState(0);
  useHaloMacAgentAutoSync(syncEpoch);

  const credentialsState = useAtomValue(macAgentCredentialsAtom);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const serverConfigs = useServerConfigs();
  const connections = useRemoteConnections();
  const retryEnvironment = useRetryEnvironment();

  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const [status, setStatus] = useState<HaloMacStatus | null>(null);
  const [source, setSource] = useState<MacConnectionSource>("unconfigured");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Separate from `error`, which every poll replaces, so a failed action stays until the next one.
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<MacControlBusyAction | null>(null);
  const [verifiedSeed, setVerifiedSeed] = useState<{
    readonly key: MacTargetKey;
    readonly status: HaloMacStatus;
  } | null>(null);

  const credentialsLoaded = credentialsState.status === "ready";
  const savedEntries = credentialsState.status === "ready" ? credentialsState.entries : [];
  const storedSelectedKey =
    credentialsState.status === "ready" ? credentialsState.selectedKey : null;

  const connectedMacEnvironments: readonly ConnectedMacEnvironmentInput[] = useMemo(
    () =>
      connections.connectedEnvironments.map((env) => ({
        environmentId: env.environmentId,
        label: env.environmentLabel,
        isEnabled: env.isEnabled,
        isConnected: env.connectionState === "connected",
        isDarwin: serverConfigs.get(env.environmentId)?.environment.platform.os === "darwin",
        routeUrls: collectUrlsForEnvironment(catalog, env.environmentId),
      })),
    [catalog, connections.connectedEnvironments, serverConfigs],
  );

  const targets: readonly MacControlTarget[] = useMemo(
    () =>
      buildMacControlTargets({
        savedEntries,
        connectedEnvironments: connectedMacEnvironments,
      }),
    [connectedMacEnvironments, savedEntries],
  );

  const selectedTarget = useMemo(
    () => resolveSelectedMacTarget(targets, storedSelectedKey),
    [storedSelectedKey, targets],
  );

  const activeTargetKey = selectedTarget?.key ?? null;
  const credentials = selectedTarget?.credentials ?? null;
  const connectedEnvironmentId = selectedTarget?.connectedEnvironmentId ?? null;

  // Clear stale status/errors/notices synchronously on switch so the previous Mac's data never
  // renders under the newly selected Mac.
  const [prevTargetKey, setPrevTargetKey] = useState<MacTargetKey | null>(activeTargetKey);
  if (prevTargetKey !== activeTargetKey) {
    setPrevTargetKey(activeTargetKey);
    setStatus(null);
    setSource("unconfigured");
    setLoading(activeTargetKey !== null);
    setRefreshing(false);
    setError(null);
    setActionError(null);
    setActionNotice(null);
    setBusyAction(null);
    if (verifiedSeed !== null && verifiedSeed.key !== activeTargetKey) {
      setVerifiedSeed(null);
    }
  }
  if (verifiedSeed !== null && verifiedSeed.key === activeTargetKey) {
    setVerifiedSeed(null);
    setStatus(verifiedSeed.status);
    setSource("tailscale-agent");
    setLoading(false);
    setError(null);
    setActionError(null);
  }

  const suggestedTailscaleUrl = useMemo(() => {
    if (selectedTarget) {
      return deriveTailscaleMacAgentUrl(selectedTarget.routeUrls);
    }
    if (catalog.entries.size === 1) {
      return deriveTailscaleMacAgentUrl(collectUrlsForEnvironment(catalog, null));
    }
    return null;
  }, [catalog, selectedTarget]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads saved Mac agent credentials from Keychain when focused.
  useEffect(() => {
    if (!isFocused) return;
    void loadMacAgentRecord();
  }, [isFocused]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to native AppState foreground/background transitions to pause polling.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      setAppActive(next === "active");
    });
    return () => subscription.remove();
  }, []);

  const inFlightRef = useRef(false);
  const pendingManualRefreshRef = useRef(false);
  const busyActionRef = useRef<MacControlBusyAction | null>(null);
  const mountedRef = useRef(true);
  const [changingTarget, setChangingTarget] = useState(false);
  const changingTargetRef = useRef(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only switching Macs cancels an action. Closing Halo itself restarts polling.
  useLayoutEffect(() => {
    busyActionRef.current = busyAction;
  }, [busyAction]);

  const selectionGuardRef = useRef(createMacSelectionGuard());
  const reconnectTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears pending Halo reconnect timers and invalidates in-flight requests on unmount.
  useEffect(() => {
    mountedRef.current = true;
    const guard = selectionGuardRef.current;
    return () => {
      mountedRef.current = false;
      guard.invalidate();
      for (const timer of reconnectTimersRef.current) {
        clearTimeout(timer);
      }
      reconnectTimersRef.current = [];
    };
  }, []);

  const pollOnce = useCallback(
    async (options?: {
      readonly manual?: boolean;
      readonly overrideCredentials?: SavedMacAgentCredentials | null;
    }) => {
      if (!credentialsLoaded) return;
      const guard = selectionGuardRef.current;
      const startEpoch = guard.currentEpoch();
      if (inFlightRef.current) {
        if (options?.manual) {
          pendingManualRefreshRef.current = true;
          setRefreshing(true);
        }
        return;
      }

      let currentCreds =
        options && "overrideCredentials" in options
          ? (options.overrideCredentials ?? null)
          : credentials;

      inFlightRef.current = true;
      if (options?.manual) setRefreshing(true);

      while (true) {
        const { epoch, signal } = guard.beginPoll();
        const reading = await readMacStatus(currentCreds, connectedEnvironmentId, signal);
        guard.endPoll(signal);
        if (!mountedRef.current || !guard.isCurrent(epoch) || reading.aborted) {
          return;
        }
        if (reading.status) setStatus(reading.status);
        setSource(reading.source);
        setError(reading.error);

        if (!pendingManualRefreshRef.current) break;
        pendingManualRefreshRef.current = false;

        currentCreds = credentials;
      }

      if (guard.isCurrent(startEpoch)) {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [connectedEnvironmentId, credentials, credentialsLoaded],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manages the live telemetry polling timer for the currently selected Mac and aborts/invalidates stale work on target switch.
  useEffect(() => {
    const guard = selectionGuardRef.current;
    if (!credentialsLoaded || !isFocused || !appActive) {
      guard.invalidate();
      inFlightRef.current = false;
      pendingManualRefreshRef.current = false;
      return;
    }
    const initial = setTimeout(() => {
      void pollOnce();
    }, 0);
    const interval = setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);
    return () => {
      guard.invalidate();
      inFlightRef.current = false;
      pendingManualRefreshRef.current = false;
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [appActive, credentialsLoaded, isFocused, pollOnce]);

  const selectTarget = useCallback((key: MacTargetKey) => {
    if (changingTargetRef.current) return;
    changingTargetRef.current = true;
    setChangingTarget(true);
    setStorageError(null);
    void selectMacTargetKey(key)
      .catch(() => {
        setStorageError(m(msg("Could not save settings")));
      })
      .finally(() => {
        changingTargetRef.current = false;
        setChangingTarget(false);
      });
  }, []);

  const triggerAppAction = useCallback(
    async (appId: HaloMacAppId, action: HaloMacAppAction) => {
      if (changingTargetRef.current || busyActionRef.current !== null) return;
      const targetCreds = credentials;
      const targetConnectedEnvId = connectedEnvironmentId;
      const targetEnvId = selectedTarget?.environmentId ?? null;

      const nextBusy = { appId, action } as const;
      busyActionRef.current = nextBusy;
      setBusyAction(nextBusy);
      setActionNotice(null);
      setActionError(null);
      setError(null);

      const outcome = await requestMacAppAction(targetCreds, targetConnectedEnvId, appId, action);
      if (!mountedRef.current || busyActionRef.current !== nextBusy) return;
      busyActionRef.current = null;
      setBusyAction(null);
      if (!outcome.completed) {
        setActionError(outcome.error);
        return;
      }

      const { response } = outcome;
      if (response.status) {
        setStatus(response.status);
        setSource(outcome.source);
      }
      if (!response.ok) {
        setActionError(response.message || m(msg("Could not run Mac app action.")));
      } else if (appId === "halo" && action === "open" && !targetConnectedEnvId) {
        setActionNotice(m(msg("Launching Halo on your Mac. Reconnecting…")));
        const targetEnvIds = macTargetReconnectEnvironmentIds({
          targetEnvironmentId: targetEnvId,
        });
        scheduleHaloReconnect(targetEnvIds, retryEnvironment, reconnectTimersRef);
      }

      if (!response.status) {
        void pollOnce();
      }
    },
    [
      connectedEnvironmentId,
      credentials,
      pollOnce,
      retryEnvironment,
      selectedTarget?.environmentId,
    ],
  );

  const savePairing = useCallback(
    async (
      next: SavedMacAgentCredentials,
      edit: boolean,
    ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      if (changingTargetRef.current) return { ok: false };
      changingTargetRef.current = true;
      setChangingTarget(true);
      setStorageError(null);
      const result = await verifyAndSavePairing(
        next,
        edit && credentials ? macCredentialKey(credentials) : undefined,
      );
      changingTargetRef.current = false;
      setChangingTarget(false);
      if (!result.ok) return result;
      if (!mountedRef.current) return { ok: true };
      setVerifiedSeed({ key: result.savedKey, status: result.status });
      return { ok: true };
    },
    [credentials],
  );

  const forgetPairing = useCallback(async () => {
    if (!selectedTarget?.credentials) return;
    const keepSelectedKey = selectedTarget.connectedEnvironmentId !== null;
    if (changingTargetRef.current) return;
    setStorageError(null);
    try {
      await forgetMacAgentCredentials(selectedTarget.key, { keepSelectedKey });
    } catch {
      setStorageError(m(msg("Could not save settings")));
      return;
    }
    if (!mountedRef.current) return;
    if (keepSelectedKey) {
      setStatus(null);
      setSource("unconfigured");
      setLoading(true);
      setError(null);
      setActionError(null);
      setActionNotice(null);
    }
  }, [selectedTarget]);

  const refresh = useCallback(() => {
    setSyncEpoch((count) => count + 1);
    void pollOnce({ manual: true });
  }, [pollOnce]);

  return {
    targets,
    selectedTarget,
    selectTarget,
    changingTarget,
    storageError,
    credentials,
    credentialsLoaded,
    suggestedTailscaleUrl,
    status,
    source,
    loading,
    refreshing,
    error,
    actionError,
    actionNotice,
    busyAction,
    haloConnected: connectedEnvironmentId !== null,
    refresh,
    triggerAppAction,
    savePairing,
    forgetPairing,
  };
}
