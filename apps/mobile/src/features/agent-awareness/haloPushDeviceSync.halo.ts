import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { runtime } from "../../lib/runtime";
import * as MobileStorage from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { buildHaloPushRegistration } from "./haloPushRegistration.halo";
import { syncHaloStatusMute } from "./haloStatusMute.halo";

const registeredEnvironmentTokens = new Set<string>();

interface SyncTrigger {
  readonly epoch: number;
  readonly observedToken?: string;
}

function hasAllowedIosNotificationPermission(
  permissions: Notifications.NotificationPermissionsStatus,
): boolean {
  return (
    permissions.granted ||
    permissions.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  );
}

/**
 * Registers this iPhone's APNs device token with every connected, enabled Halo server
 * so the Mac push watcher can deliver alerts to all paired phones.
 */
export function useHaloPushDeviceSync(): void {
  const { connectedEnvironments: environments } = useRemoteConnections();
  const network = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const [syncTrigger, setSyncTrigger] = useState<SyncTrigger>({ epoch: 0 });
  const lastObservedTokenRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-syncs APNs registration on foreground return and native token rotation.
  useEffect(() => {
    if (Platform.OS !== "ios") return;

    const appStateSubscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      setSyncTrigger((prev) => ({ epoch: prev.epoch + 1 }));
    });
    const pushTokenSubscription = Notifications.addPushTokenListener((token) => {
      if (
        token.type !== Platform.OS ||
        typeof token.data !== "string" ||
        token.data.trim().length === 0
      ) {
        return;
      }
      const trimmed = token.data.trim();
      lastObservedTokenRef.current = trimmed;
      setSyncTrigger((prev) => ({ epoch: prev.epoch + 1, observedToken: trimmed }));
    });

    return () => {
      appStateSubscription.remove();
      pushTokenSubscription.remove();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers this iPhone's APNs token with connected Halo servers when permissions allow.
  useEffect(() => {
    if (Platform.OS !== "ios" || environments.length === 0 || network === "offline") return;

    let cancelled = false;

    void (async () => {
      const permissions = await Notifications.getPermissionsAsync().catch(() => null);
      if (cancelled || !permissions || !hasAllowedIosNotificationPermission(permissions)) {
        return;
      }

      let rawToken = syncTrigger.observedToken ?? null;
      if (!rawToken) {
        const nativeToken = await Notifications.getDevicePushTokenAsync().catch(() => null);
        const lookedUp =
          nativeToken?.type === Platform.OS &&
          typeof nativeToken.data === "string" &&
          nativeToken.data.trim().length > 0
            ? nativeToken.data.trim()
            : null;
        if (lookedUp) {
          lastObservedTokenRef.current = lookedUp;
        }
        rawToken = lookedUp ?? lastObservedTokenRef.current;
      }
      if (cancelled || !rawToken) return;

      const normalizedToken = rawToken.toLowerCase();
      for (const { environmentId, isEnabled } of environments) {
        void syncHaloStatusMute(environmentId, normalizedToken, isEnabled);
      }
      const eligibleIds = environments
        .filter(
          ({ environmentId, isEnabled, connectionState }) =>
            isEnabled &&
            connectionState === "connected" &&
            readEnvironmentScope(environmentId, AuthOrchestrationReadScope),
        )
        .map(({ environmentId }) => environmentId);
      const pendingIds = eligibleIds.filter(
        (environmentId) => !registeredEnvironmentTokens.has(`${environmentId}:${normalizedToken}`),
      );
      if (pendingIds.length === 0) return;

      const deviceId = await runtime
        .runPromise(
          Effect.flatMap(
            MobileStorage.MobileStorage,
            (storage) => storage.loadOrCreateAgentAwarenessDeviceId,
          ),
        )
        .catch(() => null);
      if (cancelled || !deviceId) return;

      const registration = buildHaloPushRegistration({
        deviceId,
        token: rawToken,
        appVariant: Constants.expoConfig?.extra?.appVariant,
        bundleId: Constants.expoConfig?.ios?.bundleIdentifier,
        deviceName: Constants.deviceName,
      });
      if (cancelled || !registration) return;

      for (const environmentId of pendingIds) {
        if (cancelled) return;
        if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) continue;
        const sessionKey = `${environmentId}:${registration.token.toLowerCase()}`;
        if (registeredEnvironmentTokens.has(sessionKey)) continue;

        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.registerHaloPushDevice,
          { environmentId, input: registration },
          { reportFailure: false },
        );
        if (AsyncResult.isSuccess(result)) {
          registeredEnvironmentTokens.add(sessionKey);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [environments, network, syncTrigger]);
}
