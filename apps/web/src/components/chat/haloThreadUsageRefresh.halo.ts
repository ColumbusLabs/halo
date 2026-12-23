import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent, useState } from "react";

export const HALO_USAGE_AUTO_REFRESH_MS = 4 * 60_000;

/**
 * The thread usage card's refresh button, plus a fresh read every 4 minutes while the card is
 * mounted and the window is visible. Both skip the shared 5-minute background throttle and join a
 * read already running for the environment.
 */
export function useHaloThreadUsageRefresh(
  environmentId: EnvironmentId,
  readLimits: () => Promise<unknown>,
) {
  const [refreshing, setRefreshing] = useState(false);
  const read = () => refreshUsageLimits(environmentId, readLimits).catch(() => undefined);
  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void read().finally(() => setRefreshing(false));
  };
  const tick = useEffectEvent(() => {
    if (document.visibilityState === "visible") void read();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval timer that re-reads usage limits every 4 minutes while the card is shown
  useEffect(() => {
    const timer = setInterval(tick, HALO_USAGE_AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  return { refreshing, refresh };
}
