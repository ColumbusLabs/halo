import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";

import { modelAccentColor } from "./model-preset-switcher";

type OverviewAgent = NonNullable<ThreadSubagentOverviewRow["subagent"]>;
type AgentInstance = Pick<OverviewAgent, "providerInstanceId" | "remoteChild">;

/** The one model color the running agents share, or undefined when they differ or have none. */
export function runningAgentsColor(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  providerOf: (
    agent: AgentInstance,
  ) => { readonly driver: string; readonly accentColor?: string | undefined } | undefined,
): string | undefined {
  let shared: string | undefined;
  for (const { childShell, status, subagent, subtreeActive, workflowGroup } of rows) {
    // A workflow's own status can settle while its members still run.
    if (!isActiveSubagentStatus(status) && !(workflowGroup !== null && subtreeActive)) continue;
    const instance = subagent ?? childShell;
    const provider = instance === null ? undefined : providerOf(instance);
    const color = modelAccentColor(
      subagent?.executedModel ?? subagent?.model ?? childShell?.modelSelection.model ?? "",
      provider?.driver,
      provider?.accentColor,
    );
    if (color === undefined || (shared !== undefined && shared !== color)) return undefined;
    shared = color;
  }
  return shared;
}
