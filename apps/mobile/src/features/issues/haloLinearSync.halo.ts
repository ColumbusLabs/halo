import { useAtomValue } from "@effect/atom-react";
import { issueTrackerConnectFailure } from "@t3tools/client-runtime/state/issue-trackers";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  HALO_LINEAR_TRACKER,
  shouldSkipLinearTokenRead,
  syncLinearTokenToEnvironments,
  type SyncLinearTokenDeps,
} from "./haloLinearSyncLogic.halo";
import { peekCachedLinearTokenFingerprint, restoreLinearToken } from "./linearStorage.halo";

export {
  fingerprintLinearToken,
  HALO_LINEAR_TRACKER,
  isLinearConnectedOnServer,
  syncLinearTokenToEnvironments,
  type SyncLinearTokenDeps,
} from "./haloLinearSyncLogic.halo";

const ALREADY_CONNECTED_DETAIL = "already connected as another account";

interface LinearSyncRequest {
  readonly epoch: number;
  readonly mode: "migrate" | "replace";
}

const syncedLinearEnvironments = new Set<string>();
const replacedLinearEpochs = new Map<EnvironmentId, number>();
const linearSyncRequestAtom = Atom.make<LinearSyncRequest>({
  epoch: 0,
  mode: "migrate",
}).pipe(Atom.keepAlive);

/** Notifies the background sync hook that the user just saved a Linear API key on this iPhone. */
export function notifyHaloLinearConnected(): void {
  appAtomRegistry.update(linearSyncRequestAtom, (prev): LinearSyncRequest => ({
    epoch: prev.epoch + 1,
    mode: "replace",
  }));
}

const liveDeps: SyncLinearTokenDeps = {
  canWriteSettings: (environmentId) => readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  supportsIssues: (environmentId) =>
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .issues === true,
  listConnections: async (environmentId) => {
    const result = await executeAtomQuery(
      appAtomRegistry,
      issueTrackerEnvironment.connections({ environmentId, input: {} }),
      { reportFailure: false, reportDefect: false, refresh: true },
    );
    return AsyncResult.isSuccess(result) ? result.value : null;
  },
  connectTracker: async (environmentId, token) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      issueTrackerEnvironment.connect,
      { environmentId, input: { tracker: HALO_LINEAR_TRACKER, token } },
      { reportFailure: false },
    );
    if (AsyncResult.isSuccess(result)) return { ok: true };
    const detail = issueTrackerConnectFailure(squashAtomCommandFailure(result));
    if (detail?.includes(ALREADY_CONNECTED_DETAIL)) {
      return { ok: false, alreadyConnectedElsewhere: true };
    }
    return { ok: false };
  },
  synced: syncedLinearEnvironments,
  replacedEpochs: replacedLinearEpochs,
};

/**
 * Syncs the iPhone Keychain Linear API key to connected, enabled Halo servers that support
 * issues and grant settings write permission, so agents running on the Mac can read Linear issues.
 */
export function useHaloLinearServerSync(): void {
  const connections = useRemoteConnections();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const syncRequest = useAtomValue(linearSyncRequestAtom);
  const [foregroundEpoch, setForegroundEpoch] = useState(0);

  const eligibleEnvironments = useMemo(
    () =>
      connections.connectedEnvironments.filter(
        (env) =>
          env.isEnabled &&
          env.connectionState === "connected" &&
          serverConfigs.get(env.environmentId)?.environment.capabilities.issues === true,
      ),
    [connections.connectedEnvironments, serverConfigs],
  );
  const eligibleKey = useMemo(
    () =>
      eligibleEnvironments
        .map((env) => env.environmentId)
        .sort()
        .join(","),
    [eligibleEnvironments],
  );
  const permittedEnvironments = useEnvironmentsWithScope(
    eligibleEnvironments,
    AuthSettingsWriteScope,
  );
  const permittedKey = useMemo(
    () => [...permittedEnvironments].sort().join(","),
    [permittedEnvironments],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-checks Linear server sync when the app returns to the foreground.
  useEffect(() => {
    if (Platform.OS !== "ios") return;

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      setForegroundEpoch((prev) => prev + 1);
    });
    return () => {
      subscription.remove();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs the iPhone Keychain Linear API key to connected Halo servers so agents can access Linear issues.
  useEffect(() => {
    if (Platform.OS !== "ios" || !eligibleKey || !permittedKey) return;

    const environmentIds = permittedKey.split(",") as EnvironmentId[];
    if (
      shouldSkipLinearTokenRead({
        mode: syncRequest.mode,
        environmentIds,
        cachedTokenFingerprint: peekCachedLinearTokenFingerprint(),
        synced: syncedLinearEnvironments,
        replaceEpoch: syncRequest.epoch,
        replacedEpochs: replacedLinearEpochs,
      })
    ) {
      return;
    }

    let cancelled = false;
    const isCancelled = () => cancelled;

    void (async () => {
      const token = await restoreLinearToken().catch(() => null);
      if (cancelled || !token) return;
      await syncLinearTokenToEnvironments(
        {
          token,
          environmentIds,
          mode: syncRequest.mode,
          ...(syncRequest.mode === "replace" ? { replaceEpoch: syncRequest.epoch } : {}),
          isCancelled,
        },
        liveDeps,
      );
    })();

    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- foregroundEpoch is an intentional trigger to re-check sync when the app returns to foreground.
  }, [eligibleKey, permittedKey, foregroundEpoch, syncRequest]);
}
