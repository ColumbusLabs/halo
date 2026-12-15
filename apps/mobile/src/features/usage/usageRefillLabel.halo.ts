import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { resetCountdown } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

// Halo's Usage cards still show pool refills, which upstream's ledger view dropped.
export function refillLabel(
  window: ServerProviderUsageWindow,
  now: number,
  percent: number,
  resolve: MessageResolver,
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") {
    return resolve(msg({ context: "usage limit refill" })`↻ +${{ percent }}% now`);
  }
  if (countdown.kind === "momentarily") {
    return resolve(msg`↻ +${{ percent }}% Resets momentarily`);
  }
  return resolve(
    msg({
      context: "usage limit refill",
    })`↻ +${{ percent }}% in ${{ duration: formatDuration(countdown.ms, resolve) }}`,
  );
}
