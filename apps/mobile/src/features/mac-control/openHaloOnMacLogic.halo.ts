import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  isOpenHaloOnMacEligiblePhase,
  resolveMacAgentCredentialsForEnvironment,
  type MacAgentCredentialsState,
  type SavedMacAgentCredentials,
} from "@t3tools/client-runtime/halo-mac-control";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HaloMacStatus } from "@t3tools/contracts/haloMacAgent.halo";

export const HALO_RECONNECT_DELAYS_MS: readonly number[] = [1_500, 4_000];
export const HALO_CLOSED_FIRST_CHECK_MS = 1_500;
export const HALO_CLOSED_RECHECK_MS = 10_000;

export function resolveOpenHaloOnMacCredentials(params: {
  readonly credentialsState: MacAgentCredentialsState;
  readonly environmentId: EnvironmentId | null;
  readonly phase: EnvironmentConnectionPhase;
  readonly environmentUrls?: readonly string[];
  readonly knownEnvironmentCount?: number;
}): SavedMacAgentCredentials | null {
  if (params.credentialsState.status !== "ready") return null;
  if (!isOpenHaloOnMacEligiblePhase(params.phase)) return null;
  return resolveMacAgentCredentialsForEnvironment({
    entries: params.credentialsState.entries,
    environmentId: params.environmentId,
    environmentUrls: params.environmentUrls,
    knownEnvironmentCount: params.knownEnvironmentCount,
  });
}

export function shouldOfferOpenHaloOnMac(params: {
  readonly credentialsState: MacAgentCredentialsState;
  readonly environmentId: EnvironmentId | null;
  readonly phase: EnvironmentConnectionPhase;
  readonly environmentUrls?: readonly string[];
  readonly knownEnvironmentCount?: number;
}): boolean {
  return resolveOpenHaloOnMacCredentials(params) !== null;
}

export function haloClosedOnMac(status: HaloMacStatus): boolean {
  return status.apps.some((app) => app.id === "halo" && !app.running);
}

/**
 * Asks the Mac agent until it confirms Halo is closed. From the phone, a routine reconnect looks
 * the same as a closed app, so an unreachable agent is never read as closed.
 */
export function watchHaloClosedOnMac(input: {
  readonly readStatus: (signal: AbortSignal) => Promise<HaloMacStatus>;
  readonly onClosed: () => void;
  readonly firstDelayMs?: number;
  readonly recheckDelayMs?: number;
}): () => void {
  const { firstDelayMs = HALO_CLOSED_FIRST_CHECK_MS, recheckDelayMs = HALO_CLOSED_RECHECK_MS } =
    input;
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;

  const check = async () => {
    const closed = await input.readStatus(controller.signal).then(haloClosedOnMac, () => false);
    if (stopped) return;
    if (closed) {
      stopped = true;
      input.onClosed();
      return;
    }
    timer = setTimeout(check, recheckDelayMs);
  };
  timer = setTimeout(check, firstDelayMs);

  return () => {
    stopped = true;
    clearTimeout(timer);
    controller.abort();
  };
}

export function scheduleHaloReconnect(
  targetIds: readonly EnvironmentId[],
  retry: (id: EnvironmentId) => void,
  timers: { current: Array<ReturnType<typeof setTimeout>> },
  delays: readonly number[] = HALO_RECONNECT_DELAYS_MS,
): void {
  if (targetIds.length === 0) return;
  for (const delayMs of delays) {
    const timer = setTimeout(() => {
      for (const envId of targetIds) {
        retry(envId);
      }
    }, delayMs);
    timers.current.push(timer);
  }
}
