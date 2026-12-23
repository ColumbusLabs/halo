import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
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
  const countAtom = useMemo(
    () =>
      Atom.make((get) => {
        const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
        let total = 0;
        for (const target of targets) {
          if (
            !sessionHasScope(
              get(environmentSession.sessionStateAtom(target.environmentId)),
              AuthProvidersManageScope,
            )
          ) {
            continue;
          }
          const providers = providersByEnvironment.get(target.environmentId) ?? [];
          total += countHaloPendingProviderUpdates(providers, target.serverConfig.managedPolicy);
        }
        return total;
      }),
    [targets],
  );
  return useAtomValue(countAtom);
}
