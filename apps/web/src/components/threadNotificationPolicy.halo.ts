import type { EnvironmentId, OrchestrationV2ThreadShell } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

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
