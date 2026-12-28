import {
  createProviderInstanceBadgeResolver,
  type ProviderInstanceBadge,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";

/** Upstream's badge, but an instance that needs no badge goes by its provider's plain name. */
export function createHaloProviderBadgeResolver(
  config: Pick<ServerConfig, "providers" | "settings"> | null | undefined,
): (instanceId: ProviderInstanceId) => ProviderInstanceBadge | undefined {
  const badgeFor = createProviderInstanceBadgeResolver(config);
  return (instanceId) => {
    const badge = badgeFor(instanceId);
    if (!badge || badge.showBadge) return badge;
    const snapshot = config?.providers.find((provider) => provider.instanceId === instanceId);
    const instance = config?.settings?.providerInstances[instanceId];
    const driver = snapshot?.driver ?? instance?.driver;
    if (!driver) return badge;
    return {
      ...badge,
      displayName: resolveProviderInstanceDisplayName(
        { instanceId, driver, displayName: snapshot?.displayName ?? instance?.displayName },
        { disambiguate: false },
      ),
    };
  };
}
