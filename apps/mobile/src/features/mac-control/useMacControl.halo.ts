import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  normalizeMacAgentBaseUrl,
  runMacAgentAppAction,
} from "./macAgentApi.halo";
import {
  forgetMacAgentCredentials,
  isMacAgentTokenDismissed,
  loadMacAgentRecord,
  macAgentCredentialsAtom,
  saveMacAgentCredentials,
  type SavedMacAgentCredentials,
} from "./macAgentStorage.halo";
import { scheduleHaloReconnect } from "./openHaloOnMacLogic.halo";

const POLL_INTERVAL_MS = 2_500;
const isMacAgentRequestError = Schema.is(MacAgentRequestError);

function collectUrlsForEnvironment(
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
 * Quietly pulls ~/.t3/halo-mac-agent.json credentials from a connected macOS Halo server into
 * Keychain so the Mac screen keeps working over Tailscale even after Halo Desktop is closed.
 * Respects manual pairings and forgotten tokens, and rechecks on focus or reconnect.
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs paired Mac agent credentials from connected macOS servers into Keychain.
  useEffect(() => {
    if (!connectedKey || triggerKey < 0) return;
    const connectedIds = connectedKey.split(",") as EnvironmentId[];
    let cancelled = false;

    void loadMacAgentRecord().then(async (record) => {
      if (cancelled || !record) return;
      // Never silently overwrite an explicit manual pairing.
      if (record.credentials?.source === "manual") return;

      for (const environmentId of connectedIds) {
        if (cancelled) return;
        if (!readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope)) continue;

        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.getHaloMacAgentConfig,
          { environmentId, input: {} },
          { reportFailure: false },
        );
        if (cancelled || !AsyncResult.isSuccess(result)) continue;

        const config = result.value;
        // Require the server's explicit Tailscale URL so we never send a token to another host.
        const baseUrl = config.baseUrl ? normalizeMacAgentBaseUrl(config.baseUrl) : null;
        if (!config.installed || !config.token || !baseUrl) continue;
        if (await isMacAgentTokenDismissed(record, config.token)) continue;

        const existing = record.credentials;
        if (
          existing?.baseUrl !== baseUrl ||
          existing.token !== config.token ||
          existing.label !== config.label ||
          existing.environmentId !== environmentId
        ) {
          await saveMacAgentCredentials({
            baseUrl,
            token: config.token,
            ...(config.label ? { label: config.label } : {}),
            environmentId,
            source: "auto",
          }).catch(() => {});
        }
        break;
      }
    });

    return () => {
      cancelled = true;
    };
  }, [connectedKey, triggerKey]);
}

export type MacConnectionSource = "tailscale-agent" | "halo-server" | "offline" | "unconfigured";

export interface MacControlBusyAction {
  readonly appId: HaloMacAppId;
  readonly action: HaloMacAppAction;
}

interface MacStatusReading {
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
): Promise<MacStatusReading> {
  try {
    if (!credentials) {
      const status = environmentId ? await readHaloServerStatus(environmentId) : null;
      return { status, source: status ? "halo-server" : "unconfigured", error: null };
    }
    try {
      const status = await fetchMacAgentStatus(credentials);
      return { status, source: "tailscale-agent", error: null };
    } catch (agentError) {
      // Only fall back to the exact bound Halo environment (never a different Mac).
      const status = environmentId ? await readHaloServerStatus(environmentId) : null;
      if (!status) {
        return { status, source: "offline", error: describeMacAgentError(agentError) };
      }
      return {
        status,
        source: "halo-server",
        error:
          isMacAgentRequestError(agentError) && agentError.kind === "unauthorized"
            ? m(msg("Tailscale Mac agent token was rejected. Showing live data via Halo."))
            : m(msg("Tailscale Mac agent unreachable. Showing live data via Halo.")),
      };
    }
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

async function requestMacAppAction(
  credentials: SavedMacAgentCredentials | null,
  environmentId: EnvironmentId | null,
  appId: HaloMacAppId,
  action: HaloMacAppAction,
): Promise<MacAppActionOutcome> {
  try {
    if (credentials) {
      // Never silently replay a failed or timed-out Tailscale action against another transport.
      const response = await runMacAgentAppAction(credentials, appId, action);
      return { completed: true, response, source: "tailscale-agent" };
    }
    if (!environmentId) {
      return {
        completed: false,
        error: m(msg("Pair the Tailscale Mac agent first to control apps while Halo is closed.")),
      };
    }
    const rpc = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.runHaloMacAppAction,
      { environmentId, input: { appId, action } },
      { reportFailure: false },
    );
    return AsyncResult.isSuccess(rpc)
      ? { completed: true, response: rpc.value, source: "halo-server" }
      : {
          completed: false,
          error: m(msg("Could not reach Halo server to control Mac apps.")),
        };
  } catch (error) {
    return {
      completed: false,
      error: isMacAgentRequestError(error)
        ? describeMacAgentError(error)
        : error instanceof Error
          ? error.message
          : m(msg("Could not run Mac app action.")),
    };
  }
}

async function verifyAndSavePairing(
  next: SavedMacAgentCredentials,
): Promise<
  | { readonly ok: true; readonly status: HaloMacStatus }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const status = await fetchMacAgentStatus(next);
    await saveMacAgentCredentials({
      ...next,
      label: next.label ?? status.hostname,
      source: "manual",
    });
    return { ok: true, status };
  } catch (error) {
    return { ok: false, error: describeMacAgentError(error) };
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

  const credentials = credentialsState.status === "ready" ? credentialsState.credentials : null;
  const credentialsLoaded = credentialsState.status === "ready";

  // When credentials are saved for a specific Mac, never fall back to a different connected Mac.
  const connectedEnvironmentId: EnvironmentId | null = useMemo(() => {
    if (credentials) {
      const boundId = credentials.environmentId;
      if (!boundId) return null;
      const bound = connections.connectedEnvironments.find(
        (env) =>
          env.environmentId === boundId && env.isEnabled && env.connectionState === "connected",
      );
      return bound?.environmentId ?? null;
    }
    const darwinFirst = connections.connectedEnvironments.find(
      (env) =>
        env.isEnabled &&
        env.connectionState === "connected" &&
        serverConfigs.get(env.environmentId)?.environment.platform.os === "darwin",
    );
    if (darwinFirst) return darwinFirst.environmentId;
    const first = connections.connectedEnvironments.find(
      (env) => env.isEnabled && env.connectionState === "connected",
    );
    return first?.environmentId ?? null;
  }, [connections.connectedEnvironments, credentials, serverConfigs]);

  const suggestedTailscaleUrl = useMemo(
    () => deriveTailscaleMacAgentUrl(collectUrlsForEnvironment(catalog, connectedEnvironmentId)),
    [catalog, connectedEnvironmentId],
  );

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
  const reconnectTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears pending Halo reconnect timers when the screen unmounts.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
      let manualRun = Boolean(options?.manual);

      inFlightRef.current = true;
      if (manualRun) setRefreshing(true);

      while (true) {
        const reading = await readMacStatus(currentCreds, connectedEnvironmentId);
        if (reading.status) setStatus(reading.status);
        setSource(reading.source);
        setError(reading.error);

        if (!pendingManualRefreshRef.current) break;
        pendingManualRefreshRef.current = false;
        manualRun = true;
        currentCreds = credentials;
      }

      inFlightRef.current = false;
      setLoading(false);
      if (manualRun) setRefreshing(false);
    },
    [connectedEnvironmentId, credentials, credentialsLoaded],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manages the live telemetry polling timer while the Mac screen is focused and active.
  useEffect(() => {
    if (!credentialsLoaded || !isFocused || !appActive) return;
    const initial = setTimeout(() => {
      void pollOnce();
    }, 0);
    const interval = setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [appActive, credentialsLoaded, isFocused, pollOnce]);

  const triggerAppAction = useCallback(
    async (appId: HaloMacAppId, action: HaloMacAppAction) => {
      if (busyActionRef.current !== null) return;
      const nextBusy = { appId, action } as const;
      busyActionRef.current = nextBusy;
      setBusyAction(nextBusy);
      setActionNotice(null);
      setActionError(null);
      setError(null);

      const outcome = await requestMacAppAction(credentials, connectedEnvironmentId, appId, action);
      busyActionRef.current = null;
      if (!mountedRef.current) return;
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
      } else if (appId === "halo" && action === "open" && !connectedEnvironmentId) {
        setActionNotice(m(msg("Launching Halo on your Mac. Reconnecting…")));
        const targetEnvIds = credentials?.environmentId
          ? [credentials.environmentId as EnvironmentId]
          : connections.connectedEnvironments.map((env) => env.environmentId);
        scheduleHaloReconnect(targetEnvIds, retryEnvironment, reconnectTimersRef);
      }

      if (!response.status) {
        void pollOnce();
      }
    },
    [
      connectedEnvironmentId,
      connections.connectedEnvironments,
      credentials,
      pollOnce,
      retryEnvironment,
    ],
  );

  const savePairing = useCallback(
    async (
      next: SavedMacAgentCredentials,
    ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      const result = await verifyAndSavePairing(next);
      if (!result.ok) return result;
      setStatus(result.status);
      setSource("tailscale-agent");
      setError(null);
      setActionError(null);
      return { ok: true };
    },
    [],
  );

  const forgetPairing = useCallback(async () => {
    await forgetMacAgentCredentials();
    setStatus(null);
    setSource("unconfigured");
    setError(null);
    setActionError(null);
    void pollOnce({ overrideCredentials: null });
  }, [pollOnce]);

  const refresh = useCallback(() => {
    setSyncEpoch((count) => count + 1);
    void pollOnce({ manual: true });
  }, [pollOnce]);

  return {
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
