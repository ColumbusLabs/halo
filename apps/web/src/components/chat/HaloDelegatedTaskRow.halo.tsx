import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { CheckIcon, CircleAlertIcon, CircleStopIcon } from "lucide-react";

import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { haloDelegatedTaskId, useHaloDelegatedTaskLabel } from "./haloDelegatedTaskLabel.halo";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

const NO_THREAD = Atom.make(null);

const OUTCOME_ICONS = {
  finished: CheckIcon,
  failed: CircleAlertIcon,
  stopped: CircleStopIcon,
};

/**
 * The label and icon for a finished delegated task's row, named for the model that ran it.
 * Renders the task's provider icon when available instead of generic Lucide icons, falling back
 * to outcome icons when the provider is unknown. Null for any other item, or when the model is unknown.
 */
export function useHaloDelegatedTaskRow(
  environmentId: EnvironmentId,
  item: OrchestrationV2TurnItem,
) {
  const task = useHaloDelegatedTaskLabel(environmentId, item);
  const taskId = haloDelegatedTaskId(item);
  const subagent = useAtomValue(
    taskId === null
      ? NO_THREAD
      : environmentThreadDetails.threadOutlineAtom(scopeThreadRef(environmentId, item.threadId)),
    (thread) => thread?.projection.subagents.find((entry) => entry.id === taskId) ?? null,
  );
  const provider = useAtomValue(
    serverEnvironment.providersValueAtom(subagent?.remoteChild?.environmentId ?? environmentId),
    (providers) =>
      subagent === null
        ? null
        : (providers?.find((entry) => entry.instanceId === subagent.providerInstanceId) ?? null),
  );

  if (task === null) return null;

  const driver =
    provider?.driver ?? (subagent?.remoteChild === undefined ? subagent?.driver : undefined);

  if (driver !== undefined) {
    return {
      label: task.label,
      icon: (
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
          <ProviderInstanceIcon
            driverKind={driver}
            displayName={provider?.displayName ?? driver}
            acpRegistryIconUrl={provider?.iconUrl}
            size="compact"
            iconClassName="size-3.5"
            className="z-auto"
          />
          {task.outcome === "failed" ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-destructive ring-1 ring-card"
            />
          ) : null}
        </span>
      ),
    };
  }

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
