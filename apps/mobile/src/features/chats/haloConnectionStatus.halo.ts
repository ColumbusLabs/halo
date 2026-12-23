import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { WorkspaceState } from "../../state/workspaceModel";

/** A sync that ends sooner shows nothing, so opening the app does not flash a status. */
export const HALO_SYNC_SHOW_DELAY_MS = 1_000;
/** Retries that keep failing this long stop reading as a reconnect about to finish. */
export const HALO_STRUGGLING_AFTER_MS = 6_000;

export type HaloConnectionStatusKind =
  | "offline"
  | "reconnecting"
  | "unreachable"
  | "syncing"
  | "blocked"
  | "disconnected";

export interface HaloConnectionStatus {
  readonly kind: HaloConnectionStatusKind;
  /** What a tap retries. Empty when a retry cannot help, so the tap opens environment settings. */
  readonly retryIds: ReadonlyArray<EnvironmentId>;
}

const NOTHING_TO_RETRY: ReadonlyArray<EnvironmentId> = [];

/**
 * What the Chats title says about the connection. `struggling`: this run of statuses has lasted
 * `HALO_STRUGGLING_AFTER_MS`. Only a failed attempt makes a host unreachable: a tap must not restart
 * one still setting up over a slow network, even while another machine is failing or blocked.
 */
export function deriveHaloConnectionStatus(input: {
  readonly state: WorkspaceState;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly struggling: boolean;
}): HaloConnectionStatus {
  const { state } = input;
  // The system's offline report can be stale, and only an explicit retry ignores it.
  if (state.networkStatus === "offline") {
    const down = input.environments
      .filter((environment) => environment.isEnabled && environment.connectionState !== "connected")
      .map((environment) => environment.environmentId);
    return { kind: "offline", retryIds: down };
  }
  if (state.hasReadyEnvironment) return { kind: "syncing", retryIds: NOTHING_TO_RETRY };
  if (state.hasConnectingEnvironment) {
    const failing = state.connectingEnvironments
      .filter((environment) => environment.connectionError !== null)
      .map((environment) => environment.environmentId);
    return input.struggling && failing.length > 0
      ? { kind: "unreachable", retryIds: failing }
      : { kind: "reconnecting", retryIds: NOTHING_TO_RETRY };
  }
  if (state.connectionError !== null) return { kind: "blocked", retryIds: NOTHING_TO_RETRY };
  if (state.hasPendingShellSnapshot) return { kind: "syncing", retryIds: NOTHING_TO_RETRY };
  return { kind: "disconnected", retryIds: NOTHING_TO_RETRY };
}
