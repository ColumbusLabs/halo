import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { SettingsSection } from "./settingsLayout";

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

function isHaloProviderUpdateActive(provider: Pick<ServerProvider, "updateState">): boolean {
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

function providerCliInstallKey(provider: ServerProvider): string {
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

  return [...entries].toSorted((left, right) => entrySortRank(left) - entrySortRank(right));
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

/**
 * Consolidated CLI updates card mirroring mobile's `HaloProviderUpdatesSection`:
 * sorted rows, `current → latest` version diff, per-provider Update button,
 * `"Update all"` batch action, and `"Check for updates"`.
 */
export function HaloProviderUpdatesCard({
  environmentId,
  providers,
  readOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly?: boolean;
}) {
  const gt = useGT();
  const resolveNow = useMessages();
  const managedPolicy = useManagedPolicy(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope) && !readOnly;
  const canRefresh = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);

  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });

  const [updatingKeys, setUpdatingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const updatingKeysRef = useRef(new Set<string>());
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const entries = collectHaloEnvironmentCliProviders(providers, managedPolicy);
  const anyUpdating = entries.some((entry) => entry.isUpdating || updatingKeys.has(entry.key));
  const actionableUpdates = entries.filter(
    (entry) => entry.canUpdate && canManage && !updatingKeys.has(entry.key),
  );
  const showSummary = actionableUpdates.length >= 2;
  const updateNames = actionableUpdates.map((entry) => entry.displayName).join(", ");

  async function runProviderUpdate(entry: HaloCliProviderEntry) {
    if (!canManage || !entry.canUpdate) return;
    if (checkingRef.current || updatingKeysRef.current.has(entry.key)) return;
    updatingKeysRef.current.add(entry.key);
    setUpdatingKeys((current) => new Set(current).add(entry.key));
    setRowErrors((current) => {
      if (!current.has(entry.key)) return current;
      const next = new Map(current);
      next.delete(entry.key);
      return next;
    });

    const result = await updateProvider({
      environmentId,
      input: {
        provider: entry.provider.driver,
        instanceId: entry.provider.instanceId,
      },
    });

    updatingKeysRef.current.delete(entry.key);
    setUpdatingKeys((current) => {
      if (!current.has(entry.key)) return current;
      const next = new Set(current);
      next.delete(entry.key);
      return next;
    });

    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      const message =
        failure instanceof Error
          ? (errorDisplayMessage(failure, resolveNow) ?? failure.message)
          : resolveNow(msg`Could not update provider.`);
      setRowErrors((current) => new Map(current).set(entry.key, message));
    }
  }

  function handleUpdateAll() {
    for (const entry of actionableUpdates) {
      void runProviderUpdate(entry);
    }
  }

  async function handleCheckForUpdates() {
    if (checkingRef.current || anyUpdating || updatingKeysRef.current.size > 0 || !canRefresh) {
      return;
    }
    checkingRef.current = true;
    setChecking(true);
    setCheckError(null);

    const result = await refreshProviders({
      environmentId,
      input: { refreshModels: true, reloadSecrets: true },
    });

    checkingRef.current = false;
    setChecking(false);

    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      const message =
        failure instanceof Error
          ? (errorDisplayMessage(failure, resolveNow) ?? failure.message)
          : resolveNow(msg`Could not check for provider updates.`);
      setCheckError(message);
    }
  }

  return (
    <SettingsSection
      title={gt`CLI updates`}
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={checking || anyUpdating || !canRefresh}
          aria-busy={checking}
          onClick={() => void handleCheckForUpdates()}
        >
          <RefreshIcon refreshing={checking} />
          <span>{gt`Check for updates`}</span>
        </Button>
      }
    >
      {showSummary ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="text-sm font-medium text-foreground">
              {gt`${plural(
                { count: actionableUpdates.length },
                {
                  one: part`${{ count: actionableUpdates.length }} update available`,
                  other: part`${{ count: actionableUpdates.length }} updates available`,
                },
              )}`}
            </div>
            <p className="truncate text-xs text-muted-foreground">{updateNames}</p>
          </div>
          <Button size="xs" disabled={checking} onClick={handleUpdateAll}>
            {gt`Update all`}
          </Button>
        </div>
      ) : null}

      {entries.length === 0 ? (
        <div className="px-4 py-3 text-xs text-muted-foreground">
          {gt`No installed provider CLIs reported on this device.`}
        </div>
      ) : (
        entries.map((entry) => {
          const { provider } = entry;
          const isUpdating = entry.isUpdating || updatingKeys.has(entry.key);
          const behindLatest = isHaloProviderBehindLatest(provider);
          const updateStatus = provider.updateState?.status;
          const rowError = rowErrors.get(entry.key);

          const versionLine =
            behindLatest && entry.latestVersion !== null
              ? entry.currentVersion !== null
                ? gt`${{ current: entry.currentVersion }} → ${{ latest: entry.latestVersion }}`
                : gt`Update to ${{ latest: entry.latestVersion }}`
              : entry.currentVersion !== null
                ? entry.currentVersion
                : !provider.installed
                  ? gt`Not installed`
                  : gt`Version unknown`;

          const updatingStatusText = isUpdating
            ? (provider.updateState?.message ??
              (updateStatus === "queued" ? gt`Update queued` : gt`Updating…`))
            : null;
          const serverErrorText =
            !isUpdating && updateStatus === "failed"
              ? (provider.updateState?.message ?? gt`Update failed`)
              : null;
          const unchangedText =
            !isUpdating && updateStatus === "unchanged"
              ? (provider.updateState?.message ??
                gt`Update finished, but the installed version did not change.`)
              : null;
          const localErrorText = rowError && rowError !== serverErrorText ? rowError : undefined;

          return (
            <div key={entry.key} className="px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={entry.displayName}
                    accentColor={provider.accentColor}
                    className="size-6 shrink-0"
                    iconClassName="size-4.5"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate text-sm font-medium text-foreground">
                      {entry.displayName}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                      {versionLine}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center">
                  {isUpdating ? (
                    <span className="text-muted-foreground">
                      <Spinner className="size-4" />
                    </span>
                  ) : entry.canUpdate && canManage ? (
                    <Button
                      size="xs"
                      disabled={checking}
                      aria-label={gt`Update ${{ provider: entry.displayName }}`}
                      onClick={() => void runProviderUpdate(entry)}
                    >
                      {gt({ context: "verb, install an update" })`Update`}
                    </Button>
                  ) : updateStatus === "succeeded" && !behindLatest ? (
                    <span
                      role="img"
                      aria-label={gt`${{ provider: entry.displayName }} updated`}
                      className="inline-flex size-6 items-center justify-center text-success-foreground"
                    >
                      <CheckCircle2Icon className="size-4" aria-hidden />
                    </span>
                  ) : null}
                </div>
              </div>

              {updatingStatusText ||
              serverErrorText ||
              unchangedText ||
              entry.restartNotice ||
              entry.manualUpdateOnly ||
              provider.compatibilityAdvisory?.message ||
              localErrorText ? (
                <div className="mt-1.5 flex flex-col gap-1 pl-9 text-xs">
                  {updatingStatusText ? (
                    <p aria-live="polite" className="text-muted-foreground">
                      {updatingStatusText}
                    </p>
                  ) : null}
                  {serverErrorText ? (
                    <p role="alert" className="text-destructive-foreground">
                      {serverErrorText}
                    </p>
                  ) : null}
                  {unchangedText ? <p className="text-muted-foreground">{unchangedText}</p> : null}
                  {entry.restartNotice ? (
                    <p className="text-muted-foreground">{entry.restartNotice}</p>
                  ) : null}
                  {entry.manualUpdateOnly ? (
                    <p className="text-muted-foreground">
                      {gt`Update this provider on the environment's machine.`}
                    </p>
                  ) : null}
                  {provider.compatibilityAdvisory?.message ? (
                    <p className="text-muted-foreground">
                      {provider.compatibilityAdvisory.message}
                    </p>
                  ) : null}
                  {localErrorText ? (
                    <p role="alert" className="text-destructive-foreground">
                      {localErrorText}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })
      )}

      {checkError ? (
        <div className="px-4 py-2.5 text-xs text-destructive-foreground" role="alert">
          {checkError}
        </div>
      ) : null}
    </SettingsSection>
  );
}
