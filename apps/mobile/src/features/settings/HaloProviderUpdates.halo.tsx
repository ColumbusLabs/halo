import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";

import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentsWithScope } from "../../state/session";
import { HaloProviderUpdatesSection } from "./HaloProviderUpdatesSection.halo";
import type { SettingsTarget } from "./settings-environment-filter";

/** The CLI updates Halo lists above the accounts in Settings → Providers. */
export function HaloProviderUpdates(props: { readonly targets: ReadonlyArray<SettingsTarget> }) {
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const permittedEnvironments = useEnvironmentsWithScope(props.targets, AuthProvidersManageScope);
  return (
    <HaloProviderUpdatesSection
      targets={props.targets}
      providersByEnvironment={providersByEnvironment}
      permittedEnvironments={permittedEnvironments}
    />
  );
}
