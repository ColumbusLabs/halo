import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { m } from "../../i18n/messages";
import { useAppForeground } from "../../lib/appState";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { fetchMacAgentStatus, runMacAgentAppAction } from "./macAgentApi.halo";
import { loadMacAgentRecord, macAgentCredentialsAtom } from "./macAgentStorage.halo";
import {
  resolveOpenHaloOnMacCredentials,
  scheduleHaloReconnect,
  watchHaloClosedOnMac,
} from "./openHaloOnMacLogic.halo";
import { collectUrlsForEnvironment, describeMacAgentError } from "./useMacControl.halo";

export {
  resolveOpenHaloOnMacCredentials,
  scheduleHaloReconnect,
  shouldOfferOpenHaloOnMac,
} from "./openHaloOnMacLogic.halo";

export function useOpenHaloOnMac(
  environmentId: EnvironmentId | null,
  phase: EnvironmentConnectionPhase,
): {
  readonly available: boolean;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly error: string | null;
  readonly open: () => Promise<void>;
} {
  const credentialsState = useAtomValue(macAgentCredentialsAtom);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const connections = useRemoteConnections();
  const retryEnvironment = useRetryEnvironment();

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const environmentUrls = useMemo(
    () => (environmentId ? collectUrlsForEnvironment(catalog, environmentId) : []),
    [catalog, environmentId],
  );
  const knownEnvironmentCount = Math.max(
    catalog.entries.size,
    connections.connectedEnvironments.length,
  );
  const credentials = useMemo(
    () =>
      resolveOpenHaloOnMacCredentials({
        credentialsState,
        environmentId,
        phase,
        environmentUrls,
        knownEnvironmentCount,
      }),
    [credentialsState, environmentId, environmentUrls, knownEnvironmentCount, phase],
  );

  const agentBaseUrl = credentials?.baseUrl;
  const agentToken = credentials?.token;
  const eligible = credentials !== null;
  // Control Center or a system prompt leaves the app inactive; only the background pauses checks.
  const appForeground = useAppForeground();
  const [closed, setClosed] = useState(false);
  const available = eligible && closed;

  const targetKey = `${environmentId ?? ""}:${agentBaseUrl ?? ""}`;
  const resetKey = `${targetKey}:${available}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    if (notice !== null) setNotice(null);
    if (error !== null) setError(null);
  }
  const [prevTargetKey, setPrevTargetKey] = useState(targetKey);
  if (prevTargetKey !== targetKey) {
    setPrevTargetKey(targetKey);
    if (busy) setBusy(false);
  }

  const initialCredentialsStatusRef = useRef(credentialsState.status);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const targetKeyRef = useRef(targetKey);
  const reconnectTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks the active environment/agent key so late open actions ignore stale completions.
  useEffect(() => {
    targetKeyRef.current = targetKey;
    busyRef.current = false;
  }, [targetKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrates saved Mac agent credentials from Keychain once on mount when still loading.
  useEffect(() => {
    if (initialCredentialsStatusRef.current === "loading") {
      void loadMacAgentRecord();
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears pending Halo reconnect timers and tracks unmount cleanup.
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the Mac agent over the network whether Halo is running while the phone cannot reach it.
  useEffect(() => {
    if (!eligible || !appForeground || agentBaseUrl === undefined || agentToken === undefined)
      return;
    const stop = watchHaloClosedOnMac({
      readStatus: (signal) =>
        fetchMacAgentStatus({ baseUrl: agentBaseUrl, token: agentToken }, signal),
      onClosed: () => setClosed(true),
    });
    return () => {
      stop();
      setClosed(false);
    };
  }, [agentBaseUrl, agentToken, appForeground, eligible]);

  const open = useCallback(async () => {
    if (busyRef.current || !available || !credentials) return;
    const startedTargetKey = targetKeyRef.current;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);

    const failure = await runMacAgentAppAction(credentials, "halo", "open").then(
      (response) =>
        response.ok ? null : response.message || m(msg("Could not open Halo on your Mac.")),
      describeMacAgentError,
    );
    busyRef.current = false;
    if (!mountedRef.current || targetKeyRef.current !== startedTargetKey) {
      if (mountedRef.current) setBusy(false);
      return;
    }
    setBusy(false);
    if (failure !== null) {
      setError(failure);
      return;
    }
    setNotice(m(msg("Launching Halo on your Mac. Reconnecting…")));
    const targetEnvIds = environmentId
      ? [environmentId]
      : connections.connectedEnvironments.length === 1
        ? [connections.connectedEnvironments[0]!.environmentId]
        : [];
    scheduleHaloReconnect(targetEnvIds, retryEnvironment, reconnectTimersRef);
  }, [available, connections.connectedEnvironments, credentials, environmentId, retryEnvironment]);

  return { available, busy, notice, error, open };
}
