import type { EnvironmentId, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { CheckIcon, CircleAlertIcon, CircleStopIcon } from "lucide-react";

import { useHaloDelegatedTaskLabel } from "./haloDelegatedTaskLabel.halo";

const OUTCOME_ICONS = {
  finished: CheckIcon,
  failed: CircleAlertIcon,
  stopped: CircleStopIcon,
};

/**
 * The label and icon for a finished delegated task's row, named for the model that ran it. Null for
 * any other item, or when the model is unknown.
 */
export function useHaloDelegatedTaskRow(
  environmentId: EnvironmentId,
  item: OrchestrationV2TurnItem,
) {
  const task = useHaloDelegatedTaskLabel(environmentId, item);
  if (task === null) return null;
  const Icon = OUTCOME_ICONS[task.outcome];
  return {
    label: task.label,
    icon: (
      <Icon
        aria-hidden
        className={
          task.outcome === "failed"
            ? "block size-4 shrink-0 stroke-2 text-destructive-foreground"
            : "block size-4 shrink-0 stroke-2 opacity-70"
        }
      />
    ),
  };
}
