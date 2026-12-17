import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

import type { MacAgentCredentialsState } from "./macAgentStorage.halo";

export const HALO_RECONNECT_DELAYS_MS: readonly number[] = [1_500, 4_000];

export function shouldOfferOpenHaloOnMac(params: {
  readonly credentialsState: MacAgentCredentialsState;
  readonly environmentId: EnvironmentId | null;
  readonly phase: EnvironmentConnectionPhase;
}): boolean {
  if (params.credentialsState.status !== "ready") return false;
  const { credentials } = params.credentialsState;
  if (credentials === null) return false;
  if (
    credentials.environmentId !== undefined &&
    credentials.environmentId !== params.environmentId
  ) {
    return false;
  }
  return (
    params.phase === "error" || params.phase === "available" || params.phase === "reconnecting"
  );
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
