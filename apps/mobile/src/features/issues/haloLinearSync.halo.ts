import { useAtomValue } from "@effect/atom-react";
import { issueTrackerConnectFailure } from "@t3tools/client-runtime/state/issue-trackers";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  IssueTrackerKind,
  type EnvironmentId,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { restoreLinearToken } from "./linearStorage.halo";

export const HALO_LINEAR_TRACKER = IssueTrackerKind.make("linear");

const ALREADY_CONNECTED_DETAIL = "already connected as another account";

/** Non-reversible two-lane 32-bit FNV-1a hex fingerprint + length for in-memory dedup keys. */
export function fingerprintLinearToken(token: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${token.length}`;
}

export function isLinearConnectedOnServer(list: IssueTrackerConnectionList): boolean {
  return [...list.trackers, ...(list.accounts ?? [])].some(
    (entry) => entry.tracker === HALO_LINEAR_TRACKER && entry.connected && entry.account !== null,
  );
}

export interface SyncLinearTokenDeps {
  readonly canWriteSettings: (environmentId: EnvironmentId) => boolean;
  readonly supportsIssues: (environmentId: EnvironmentId) => boolean;
  readonly listConnections: (
    environmentId: EnvironmentId,
  ) => Promise<IssueTrackerConnectionList | null>;
  readonly connectTracker: (
    environmentId: EnvironmentId,
    token: string,
  ) => Promise<{ readonly ok: boolean; readonly alreadyConnectedElsewhere?: boolean }>;
  readonly synced: Set<string>;
}

export async function syncLinearTokenToEnvironments(
  input: {
    readonly token: string;
    readonly environmentIds: ReadonlyArray<EnvironmentId>;
    readonly mode: "migrate" | "replace";
    readonly isCancelled?: () => boolean;
  },
  deps: SyncLinearTokenDeps,
): Promise<void> {
  const trimmed = input.token.trim();
  if (trimmed.length === 0) return;

  const fingerprint = fingerprintLinearToken(trimmed);
  for (const environmentId of input.environmentIds) {
    if (input.isCancelled?.()) return;
    if (!deps.canWriteSettings(environmentId) || !deps.supportsIssues(environmentId)) {
      continue;
    }

    const cacheKey = `${environmentId}:${fingerprint}`;
    if (input.mode === "migrate") {
      if (deps.synced.has(cacheKey)) continue;
      const list = await deps.listConnections(environmentId);
      if (input.isCancelled?.()) return;
      if (list === null) continue;
      if (isLinearConnectedOnServer(list)) {
        deps.synced.add(cacheKey);
        continue;
      }
    }

    const result = await deps.connectTracker(environmentId, trimmed);
    if (result.ok || result.alreadyConnectedElsewhere) {
      deps.synced.add(cacheKey);
    }
  }
}

interface LinearSyncRequest {
  readonly epoch: number;
  readonly token?: string;
  readonly mode: "migrate" | "replace";
}

const syncedLinearEnvironments = new Set<string>();
const linearSyncRequestAtom = Atom.make<LinearSyncRequest>({
  epoch: 0,
  mode: "migrate",
}).pipe(Atom.keepAlive);

/** Notifies the background sync hook that the user just saved a Linear API key on this iPhone. */
export function notifyHaloLinearConnected(token: string): void {
  const trimmed = token.trim();
  if (trimmed.length === 0) return;
  appAtomRegistry.update(linearSyncRequestAtom, (prev): LinearSyncRequest => ({
    epoch: prev.epoch + 1,
    token: trimmed,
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
  const lastProcessedReplaceEpochRef = useRef(0);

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
    let cancelled = false;
    const isCancelled = () => cancelled;

    const pendingReplace =
      syncRequest.mode === "replace" &&
      syncRequest.token &&
      syncRequest.epoch > lastProcessedReplaceEpochRef.current;

    if (pendingReplace && syncRequest.token) {
      lastProcessedReplaceEpochRef.current = syncRequest.epoch;
      void syncLinearTokenToEnvironments(
        { token: syncRequest.token, environmentIds, mode: "replace", isCancelled },
        liveDeps,
      );
    } else {
      void (async () => {
        const token = await restoreLinearToken().catch(() => null);
        if (cancelled || !token) return;
        await syncLinearTokenToEnvironments(
          { token, environmentIds, mode: "migrate", isCancelled },
          liveDeps,
        );
      })();
    }

    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- foregroundEpoch is an intentional trigger to re-check sync when the app returns to foreground.
  }, [eligibleKey, permittedKey, foregroundEpoch, syncRequest]);
}
