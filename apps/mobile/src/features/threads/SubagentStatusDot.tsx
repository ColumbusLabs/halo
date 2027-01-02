import { View } from "react-native";

import { cn } from "../../lib/cn";
import { LiveActivityDots } from "./live-activity-dots";
import type { SubagentRowTone } from "./threadAgentsPresentation";

const TONE_CLASS = {
  needsYou: "bg-warning-foreground",
  working: "bg-adaptive-sky-600-400",
  completed: "bg-adaptive-emerald-600-400",
  failed: "bg-adaptive-rose-600-400",
  stopped: "bg-foreground-muted",
} as const satisfies Record<SubagentRowTone, string>;

export const SUBAGENT_TONE_TEXT_CLASS = {
  needsYou: "text-warning-foreground",
  working: "text-adaptive-sky-600-400",
  completed: "text-adaptive-emerald-600-400",
  failed: "text-adaptive-rose-600-400",
  stopped: "text-foreground-muted",
} as const satisfies Record<SubagentRowTone, string>;

export function SubagentStatusDot({
  tone,
  placement = "inline",
  halo = false,
}: {
  readonly tone: SubagentRowTone;
  readonly placement?: "inline" | "sheet";
  /** The larger status slot in the agents list. */
  readonly halo?: boolean;
}) {
  if (tone === "working") return <LiveActivityDots size={halo ? 14 : 12} />;
  return (
    <View
      className={cn(
        "shrink-0 rounded-full",
        placement === "sheet" ? "h-2 w-2" : "h-1.5 w-1.5",
        TONE_CLASS[tone],
      )}
    />
  );
}
