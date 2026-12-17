import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { runMacAgentAppAction } from "./macAgentApi.halo";
import { loadMacAgentRecord, macAgentCredentialsAtom } from "./macAgentStorage.halo";
import { scheduleHaloReconnect, shouldOfferOpenHaloOnMac } from "./openHaloOnMacLogic.halo";
import { describeMacAgentError } from "./useMacControl.halo";

export { scheduleHaloReconnect, shouldOfferOpenHaloOnMac } from "./openHaloOnMacLogic.halo";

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
  const connections = useRemoteConnections();
  const retryEnvironment = useRetryEnvironment();

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const credentials = credentialsState.status === "ready" ? credentialsState.credentials : null;
  const available = shouldOfferOpenHaloOnMac({ credentialsState, environmentId, phase });

  const resetKey = `${environmentId ?? ""}:${available}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    if (notice !== null) setNotice(null);
    if (error !== null) setError(null);
  }

  const initialCredentialsStatusRef = useRef(credentialsState.status);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const reconnectTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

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

  const open = useCallback(async () => {
    if (busyRef.current || !available || !credentials) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);

    try {
      const response = await runMacAgentAppAction(credentials, "halo", "open");
      if (!mountedRef.current) return;
      if (response.ok) {
        setNotice(m(msg("Launching Halo on your Mac. Reconnecting…")));
        const targetEnvIds = environmentId
          ? [environmentId]
          : connections.connectedEnvironments.map((env) => env.environmentId);
        scheduleHaloReconnect(targetEnvIds, retryEnvironment, reconnectTimersRef);
      } else {
        setError(response.message || m(msg("Could not open Halo on your Mac.")));
      }
    } catch (actionError) {
      if (!mountedRef.current) return;
      setError(describeMacAgentError(actionError));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  }, [available, connections.connectedEnvironments, credentials, environmentId, retryEnvironment]);

  return { available, busy, notice, error, open };
}
