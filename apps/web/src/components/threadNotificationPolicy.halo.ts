import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { serverEnvironment } from "../state/server";

export function isMutedAutomationRun(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  thread: Pick<OrchestrationV2ThreadShell, "latestRunAutomation">,
): boolean {
  return (
    thread.latestRunAutomation === true &&
    registry.get(serverEnvironment.configValueAtom(environmentId))?.settings
      .haloAutomationNotifications !== true
  );
}
