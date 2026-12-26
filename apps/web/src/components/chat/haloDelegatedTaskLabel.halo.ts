// Halo names a finished delegated task for the model that ran it ("Opus 5.5 task finished · …"),
// as its mobile feed does, with an icon for how it ended.
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";

// The server writes the outcome last, which a one-line row truncates away.
const SINGLE_DELEGATED_TASK_SUMMARY = /^Delegated task(?: "(.+)")? (finished|failed|stopped)$/s;

const NO_THREAD = Atom.make(null);

export type HaloDelegatedTaskOutcome = "finished" | "failed" | "stopped";

export interface HaloDelegatedTaskLabel {
  readonly label: string;
  readonly outcome: HaloDelegatedTaskOutcome;
}

/** The one delegated task a notification reports the end of, if it reports exactly one. */
export function haloDelegatedTaskId(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "notification" &&
    item.source.kind === "delegated_task" &&
    item.source.taskIds.length === 1 &&
    SINGLE_DELEGATED_TASK_SUMMARY.test(item.summary)
    ? item.source.taskIds[0]!
    : null;
}

/**
 * Names the task's model and leads with how it ended. Null when the item is not one delegated
 * task's outcome, or no model or provider can be named, so the caller keeps its own label.
 */
export function haloDelegatedTaskLabel(
  item: OrchestrationV2TurnItem,
  task: Pick<
    OrchestrationV2Subagent,
    "driver" | "model" | "modelSelection" | "executedModel" | "remoteChild"
  >,
  provider: Pick<ServerProvider, "driver" | "models"> | undefined,
  resolve: MessageResolver,
): HaloDelegatedTaskLabel | null {
  if (item.type !== "notification" || haloDelegatedTaskId(item) === null) return null;
  const match = SINGLE_DELEGATED_TASK_SUMMARY.exec(item.summary)!;
  // A remote task's own driver is only a "remote" label.
  const driver = provider?.driver ?? (task.remoteChild === undefined ? task.driver : undefined);
  if (driver === undefined) return null;
  const { modelLabel, modelSlug } = resolveSubagentMetadata(
    // The model the provider reported running beats the one asked for.
    { model: task.executedModel ?? task.model, modelSelection: task.modelSelection, provider },
    resolve,
  );
  const model = modelSlug === null ? providerClients.get(driver)?.label : modelLabel;
  if (!model) return null;
  const title = match[1];
  const outcome = match[2] as HaloDelegatedTaskOutcome;
  switch (outcome) {
    case "failed":
      return {
        outcome,
        label: title
          ? resolve(msg`${{ model }} task failed · ${{ title }}`)
          : resolve(msg`${{ model }} task failed`),
      };
    case "stopped":
      return {
        outcome,
        label: title
          ? resolve(msg`${{ model }} task stopped · ${{ title }}`)
          : resolve(msg`${{ model }} task stopped`),
      };
    case "finished":
      return {
        outcome,
        label: title
          ? resolve(msg`${{ model }} task finished · ${{ title }}`)
          : resolve(msg`${{ model }} task finished`),
      };
  }
}

export function useHaloDelegatedTaskLabel(
  environmentId: EnvironmentId,
  item: OrchestrationV2TurnItem,
): HaloDelegatedTaskLabel | null {
  const messages = useMessages();
  const taskId = haloDelegatedTaskId(item);
  const task = useAtomValue(
    taskId === null
      ? NO_THREAD
      : environmentThreadDetails.threadOutlineAtom(scopeThreadRef(environmentId, item.threadId)),
    (thread) => thread?.projection.subagents.find((subagent) => subagent.id === taskId) ?? null,
  );
  // A task in a linked environment runs a provider instance of that environment. Provider health
  // pushes replace these objects, so the row reads only the finished label string.
  const label = useAtomValue(
    serverEnvironment.providersValueAtom(task?.remoteChild?.environmentId ?? environmentId),
    (providers) =>
      task === null
        ? null
        : (haloDelegatedTaskLabel(
            item,
            task,
            providers?.find((entry) => entry.instanceId === task.providerInstanceId),
            messages,
          )?.label ?? null),
  );
  const outcome = haloDelegatedTaskOutcome(item);
  return label === null || outcome === null ? null : { label, outcome };
}

function haloDelegatedTaskOutcome(item: OrchestrationV2TurnItem): HaloDelegatedTaskOutcome | null {
  if (item.type !== "notification") return null;
  return (
    (SINGLE_DELEGATED_TASK_SUMMARY.exec(item.summary)?.[2] as HaloDelegatedTaskOutcome) ?? null
  );
}
