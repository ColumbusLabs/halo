import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { countHaloPendingProviderUpdates } from "./haloProviderUpdatesLogic.halo";
import type { SettingsTarget } from "./settings-environment-filter";

export const pendingHaloProviderUpdateCountAtom = Atom.make((get) => {
  const presentations = get(environmentPresentations.presentationsWithProvidersAtom);
  let total = 0;
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
      continue;
    }
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthProvidersManageScope,
      )
    ) {
      continue;
    }
    total += countHaloPendingProviderUpdates(
      presentation.serverConfig.providers,
      presentation.serverConfig.managedPolicy,
    );
  }
  return total;
}).pipe(Atom.withLabel("halo-pending-provider-update-count"));

export function usePendingHaloProviderUpdateCountForTargets(
  targets: ReadonlyArray<Pick<SettingsTarget, "environmentId" | "serverConfig">>,
): number {
  // Key on the stable list of environment IDs so parent re-renders with a fresh `targets` array
  // do not tear down and recreate the reactive Atom subscription on every render.
  const targetEnvKey = targets.map((target) => target.environmentId).join("\0");
  const countAtom = useMemo(() => {
    const environmentIds =
      targetEnvKey.length > 0 ? (targetEnvKey.split("\0") as EnvironmentId[]) : [];
    return Atom.make((get) => {
      if (environmentIds.length === 0) return 0;
      const presentations = get(environmentPresentations.presentationsWithProvidersAtom);
      const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
      let total = 0;
      for (const environmentId of environmentIds) {
        if (
          !sessionHasScope(
            get(environmentSession.sessionStateAtom(environmentId)),
            AuthProvidersManageScope,
          )
        ) {
          continue;
        }
        const presentation = presentations.get(environmentId);
        const providers =
          providersByEnvironment.get(environmentId) ?? presentation?.serverConfig?.providers ?? [];
        total += countHaloPendingProviderUpdates(
          providers,
          presentation?.serverConfig?.managedPolicy,
        );
      }
      return total;
    });
  }, [targetEnvKey]);
  return useAtomValue(countAtom);
}
