import { defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";

export interface HaloCliProviderEntry {
  readonly key: string;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly canUpdate: boolean;
  readonly isUpdating: boolean;
  readonly manualUpdateOnly: boolean;
  readonly currentVersion: string | null;
  readonly latestVersion: string | null;
  readonly restartNotice: string | null;
}

export function isHaloProviderUpdateActive(provider: Pick<ServerProvider, "updateState">): boolean {
  return provider.updateState?.status === "queued" || provider.updateState?.status === "running";
}

export function isHaloProviderBehindLatest(provider: ServerProvider): boolean {
  const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
  return (
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.latestVersion !== null &&
    compatibility !== "broken" &&
    compatibility !== "unsupported"
  );
}

export function canHaloUpdateProvider(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    isHaloProviderBehindLatest(provider) &&
    provider.versionAdvisory?.canUpdate === true &&
    !isHaloProviderUpdateActive(provider)
  );
}

export function getHaloProviderRestartNotice(
  provider: Pick<ServerProvider, "version" | "installedVersion" | "updateState">,
): string | null {
  return provider.updateState?.status === "succeeded" &&
    provider.installedVersion != null &&
    provider.version != null &&
    provider.installedVersion !== provider.version
    ? provider.updateState.message
    : null;
}

export function providerCliInstallKey(provider: ServerProvider): string {
  return provider.driver === "acpRegistry"
    ? `${provider.driver}\0${provider.instanceId}`
    : `${provider.driver}\0${provider.versionAdvisory?.updateCommand ?? ""}`;
}

function nonIdleFinishedAt(provider: ServerProvider): string | null {
  const state = provider.updateState;
  if (!state || state.status === "idle") {
    return null;
  }
  return state.finishedAt;
}

function chooseRepresentativeCliProvider(
  current: ServerProvider,
  candidate: ServerProvider,
): ServerProvider {
  const candidateActive = isHaloProviderUpdateActive(candidate);
  const currentActive = isHaloProviderUpdateActive(current);
  if (candidateActive !== currentActive) {
    return candidateActive ? candidate : current;
  }

  const candidateFinishedAt = nonIdleFinishedAt(candidate);
  const currentFinishedAt = nonIdleFinishedAt(current);
  if (candidateFinishedAt !== currentFinishedAt) {
    if (candidateFinishedAt === null) return current;
    if (currentFinishedAt === null) return candidate;
    return candidateFinishedAt > currentFinishedAt ? candidate : current;
  }

  const defaultInstanceId = defaultInstanceIdForDriver(candidate.driver);
  const candidateDefault = candidate.instanceId === defaultInstanceId;
  const currentDefault = current.instanceId === defaultInstanceId;
  if (candidateDefault !== currentDefault) {
    return candidateDefault ? candidate : current;
  }

  if (candidate.checkedAt !== current.checkedAt) {
    return candidate.checkedAt > current.checkedAt ? candidate : current;
  }

  return current;
}

function entrySortRank(entry: HaloCliProviderEntry): number {
  if (entry.canUpdate || entry.isUpdating) return 0;
  if (entry.manualUpdateOnly) return 1;
  const status = entry.provider.updateState?.status;
  if (status === "failed" || status === "unchanged") return 2;
  return 3;
}

export function collectHaloEnvironmentCliProviders(
  providers: ReadonlyArray<ServerProvider>,
  managedPolicy?: ServerConfig["managedPolicy"],
): ReadonlyArray<HaloCliProviderEntry> {
  const groups = new Map<string, { representative: ServerProvider; count: number }>();

  for (const provider of providers) {
    if (!provider.enabled) continue;
    if (!isManagedDriverAllowed(managedPolicy, provider.driver)) continue;
    const hasNonIdleUpdate =
      provider.updateState !== undefined && provider.updateState.status !== "idle";
    if (!provider.installed && !hasNonIdleUpdate) continue;

    const key = providerCliInstallKey(provider);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { representative: provider, count: 1 });
    } else {
      groups.set(key, {
        representative: chooseRepresentativeCliProvider(existing.representative, provider),
        count: existing.count + 1,
      });
    }
  }

  const entries: HaloCliProviderEntry[] = [];
  for (const [key, { representative, count }] of groups) {
    const isUpdating = isHaloProviderUpdateActive(representative);
    const canUpdate = canHaloUpdateProvider(representative);
    const behindLatest = isHaloProviderBehindLatest(representative);
    const manualUpdateOnly =
      !isUpdating && behindLatest && representative.versionAdvisory?.canUpdate !== true;
    const displayName =
      count >= 2 && representative.driver !== "acpRegistry"
        ? (PROVIDER_DISPLAY_NAMES[representative.driver] ??
          representative.displayName ??
          representative.driver)
        : (representative.displayName ??
          PROVIDER_DISPLAY_NAMES[representative.driver] ??
          representative.driver);

    entries.push({
      key,
      provider: representative,
      displayName,
      canUpdate,
      isUpdating,
      manualUpdateOnly,
      currentVersion:
        representative.installedVersion ??
        representative.version ??
        representative.versionAdvisory?.currentVersion ??
        null,
      latestVersion: representative.versionAdvisory?.latestVersion ?? null,
      restartNotice: getHaloProviderRestartNotice(representative),
    });
  }

  return [...entries].sort((left, right) => entrySortRank(left) - entrySortRank(right));
}

export function collectHaloActionableProviderUpdates(
  providers: ReadonlyArray<ServerProvider>,
  managedPolicy?: ServerConfig["managedPolicy"],
): ReadonlyArray<HaloCliProviderEntry> {
  return collectHaloEnvironmentCliProviders(providers, managedPolicy).filter(
    (entry) => entry.canUpdate,
  );
}

export function countHaloPendingProviderUpdates(
  providers: ReadonlyArray<ServerProvider>,
  managedPolicy?: ServerConfig["managedPolicy"],
): number {
  return collectHaloActionableProviderUpdates(providers, managedPolicy).length;
}
