import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ComponentProps } from "react";

import { LiveAccentColorContext } from "./live-activity-dots";
import { modelAccentColor } from "./model-preset-switcher";
import { SubagentStatusDot } from "./SubagentStatusDot";

/**
 * A subagent's status in its parent chat, with dots colored for the model it runs. It replaces the
 * chat's own accent even when the subagent's model has none, so an agent never wears its parent's.
 */
export function HaloSubagentStatusDot({
  model,
  provider,
  ...props
}: ComponentProps<typeof SubagentStatusDot> & {
  readonly model: OrchestrationV2Subagent["model"] | undefined;
  readonly provider: {
    readonly driver: string | undefined;
    readonly provider: { readonly accentColor?: string | undefined } | undefined;
  };
}) {
  return (
    <LiveAccentColorContext
      value={modelAccentColor(model ?? "", provider.driver, provider.provider?.accentColor)}
    >
      <SubagentStatusDot {...props} />
    </LiveAccentColorContext>
  );
}
