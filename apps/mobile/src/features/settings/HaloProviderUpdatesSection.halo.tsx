import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg, part, plural, T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { m } from "../../i18n/haloMessages.halo";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import {
  collectHaloEnvironmentCliProviders,
  isHaloProviderBehindLatest,
  type HaloCliProviderEntry,
} from "./haloProviderUpdatesLogic.halo";
import type { SettingsTarget } from "./settings-environment-filter";

interface ProviderUpdateRow {
  readonly rowKey: string;
  readonly environment: SettingsTarget;
  readonly canManage: boolean;
  readonly entry: HaloCliProviderEntry;
}

function rowSortRank(row: ProviderUpdateRow): number {
  const { entry } = row;
  if (entry.canUpdate || entry.isUpdating) return 0;
  if (entry.manualUpdateOnly) return 1;
  const status = entry.provider.updateState?.status;
  if (status === "failed" || status === "unchanged") return 2;
  return 3;
}

export function HaloProviderUpdatesSection(props: {
  readonly targets: ReadonlyArray<SettingsTarget>;
  readonly providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>;
  readonly permittedEnvironments: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const readableEnvironments = useEnvironmentsWithScope(props.targets, AuthOrchestrationReadScope);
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

  if (props.targets.length === 0) {
    return null;
  }

  const rows: ProviderUpdateRow[] = [];
  for (const environment of props.targets) {
    const providers = props.providersByEnvironment.get(environment.environmentId) ?? [];
    const canManage = props.permittedEnvironments.has(environment.environmentId);
    const entries = collectHaloEnvironmentCliProviders(
      providers,
      environment.serverConfig.managedPolicy,
    );
    for (const entry of entries) {
      rows.push({
        rowKey: `${environment.environmentId}\0${entry.key}`,
        environment,
        canManage,
        entry,
      });
    }
  }
  const sortedRows = [...rows].sort((left, right) => rowSortRank(left) - rowSortRank(right));
  const anyUpdating = sortedRows.some(
    (row) => row.entry.isUpdating || updatingKeys.has(row.rowKey),
  );
  const actionableUpdates = sortedRows.filter(
    (row) => row.entry.canUpdate && row.canManage && !updatingKeys.has(row.rowKey),
  );
  const multiEnvironment = props.targets.length > 1;
  const canRefresh = props.targets.some(
    (target) =>
      target.connection.phase === "connected" && readableEnvironments.has(target.environmentId),
  );

  async function runProviderUpdate(row: ProviderUpdateRow) {
    if (!row.canManage || !row.entry.canUpdate) return;
    if (checkingRef.current || updatingKeysRef.current.has(row.rowKey)) return;
    updatingKeysRef.current.add(row.rowKey);
    setUpdatingKeys((current) => new Set(current).add(row.rowKey));
    setRowErrors((current) => {
      if (!current.has(row.rowKey)) return current;
      const next = new Map(current);
      next.delete(row.rowKey);
      return next;
    });

    const result = await updateProvider({
      environmentId: row.environment.environmentId,
      input: {
        provider: row.entry.provider.driver,
        instanceId: row.entry.provider.instanceId,
      },
    });

    updatingKeysRef.current.delete(row.rowKey);
    setUpdatingKeys((current) => {
      if (!current.has(row.rowKey)) return current;
      const next = new Set(current);
      next.delete(row.rowKey);
      return next;
    });

    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      const message =
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : m(msg`Could not update provider.`);
      setRowErrors((current) => new Map(current).set(row.rowKey, message));
    }
  }

  function handleUpdateAll() {
    for (const row of actionableUpdates) {
      void runProviderUpdate(row);
    }
  }

  async function handleCheckForUpdates() {
    if (checkingRef.current || anyUpdating || updatingKeysRef.current.size > 0) return;
    const targets = props.targets.filter(
      (target) =>
        target.connection.phase === "connected" && readableEnvironments.has(target.environmentId),
    );
    if (targets.length === 0) return;

    checkingRef.current = true;
    setChecking(true);
    setCheckError(null);

    const failures = await Promise.all(
      targets.map(async (target) => {
        const result = await refreshProviders({
          environmentId: target.environmentId,
          input: { refreshModels: true, reloadSecrets: true },
        });
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) {
          return null;
        }
        const failure = squashAtomCommandFailure(result);
        const message =
          failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : m(msg`Could not check for provider updates.`);
        return multiEnvironment ? `${target.label}: ${message}` : message;
      }),
    );

    checkingRef.current = false;
    setChecking(false);
    const messages = failures.filter((item): item is string => item !== null);
    if (messages.length > 0) {
      setCheckError(messages.join("\n"));
    }
  }

  const showSummary = actionableUpdates.length >= 2;
  const updateNames = actionableUpdates
    .map((row) =>
      multiEnvironment
        ? `${row.environment.label} · ${row.entry.displayName}`
        : row.entry.displayName,
    )
    .join(", ");

  return (
    <SettingsSection title={gt`CLI updates`}>
      {showSummary ? (
        <View
          className={
            stacked
              ? "min-h-16 items-start gap-3 px-4 py-3"
              : "min-h-16 flex-row items-center gap-3 px-4 py-3"
          }
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text textRole="body" className="font-t3-medium text-foreground">
              {gt`${plural(
                { count: actionableUpdates.length },
                {
                  one: part`${{ count: actionableUpdates.length }} update available`,
                  other: part`${{ count: actionableUpdates.length }} updates available`,
                },
              )}`}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {updateNames}
            </Text>
          </View>
          <ControlPill
            variant="primary"
            label={gt`Update all`}
            accessibilityLabel={gt`Update all`}
            disabled={checking}
            onPress={handleUpdateAll}
          />
        </View>
      ) : null}
      {sortedRows.map((row, index) => {
        const { entry, environment, canManage, rowKey } = row;
        const { provider } = entry;
        const isUpdating = entry.isUpdating || updatingKeys.has(rowKey);
        const behindLatest = isHaloProviderBehindLatest(provider);
        const updateStatus = provider.updateState?.status;
        const rowError = rowErrors.get(rowKey);
        const versionBase =
          behindLatest && entry.latestVersion !== null
            ? entry.currentVersion !== null
              ? gt`${{ current: entry.currentVersion }} → ${{ latest: entry.latestVersion }}`
              : gt`Update to ${{ latest: entry.latestVersion }}`
            : entry.currentVersion !== null
              ? entry.currentVersion
              : !provider.installed
                ? gt`Not installed`
                : gt`Version unknown`;
        const versionLine = multiEnvironment
          ? `${environment.label} · ${versionBase}`
          : versionBase;
        const showTopDivider = showSummary || index > 0;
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

        const trailing = isUpdating ? (
          <View className="h-11 w-11 items-center justify-center">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : entry.canUpdate && canManage ? (
          <ControlPill
            variant="primary"
            label={gt({ context: "verb, install an update" })`Update`}
            accessibilityLabel={gt`Update ${{ provider: entry.displayName }}`}
            disabled={checking}
            onPress={() => void runProviderUpdate(row)}
          />
        ) : updateStatus === "succeeded" && !behindLatest ? (
          <View
            accessible
            accessibilityLabel={gt`${{ provider: entry.displayName }} updated`}
            className="h-11 w-11 items-center justify-center"
          >
            <SymbolView
              name="checkmark.circle.fill"
              size={20}
              tintColorClassName="accent-primary-text"
              type="monochrome"
            />
          </View>
        ) : null;

        return (
          <View key={rowKey} className={cn(showTopDivider && "border-t border-border-subtle")}>
            <View
              className={
                stacked
                  ? "min-h-16 items-start gap-3 px-4 py-3"
                  : "min-h-16 flex-row items-center gap-3 px-4 py-3"
              }
            >
              <View className="min-w-0 flex-1 flex-row items-center gap-3">
                <View className="size-6 items-center justify-center">
                  <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={20} />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text textRole="body" className="text-foreground" numberOfLines={1}>
                    {entry.displayName}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {versionLine}
                  </Text>
                </View>
              </View>
              {trailing}
            </View>
            {updatingStatusText ||
            serverErrorText ||
            unchangedText ||
            entry.restartNotice ||
            entry.manualUpdateOnly ||
            provider.compatibilityAdvisory?.message ||
            localErrorText ? (
              <View className="gap-1 px-4 pb-3">
                {updatingStatusText ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    textRole="footnote"
                    className="text-foreground-muted"
                  >
                    {updatingStatusText}
                  </Text>
                ) : null}
                {serverErrorText ? (
                  <Text
                    selectable
                    accessibilityRole="alert"
                    textRole="footnote"
                    className="text-danger-foreground"
                  >
                    {serverErrorText}
                  </Text>
                ) : null}
                {unchangedText ? (
                  <Text selectable textRole="footnote" className="text-foreground-muted">
                    {unchangedText}
                  </Text>
                ) : null}
                {entry.restartNotice ? (
                  <Text selectable textRole="footnote" className="text-foreground-muted">
                    {entry.restartNotice}
                  </Text>
                ) : null}
                {entry.manualUpdateOnly ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>Update this provider on the environment's machine.</T>
                  </Text>
                ) : null}
                {provider.compatibilityAdvisory?.message ? (
                  <Text selectable textRole="footnote" className="text-foreground-muted">
                    {provider.compatibilityAdvisory.message}
                  </Text>
                ) : null}
                {localErrorText ? (
                  <Text
                    selectable
                    accessibilityRole="alert"
                    textRole="footnote"
                    className="text-danger-foreground"
                  >
                    {localErrorText}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
      <View
        className={cn((showSummary || sortedRows.length > 0) && "border-t border-border-subtle")}
      >
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Check for updates`}
          loading={checking}
          disabled={checking || anyUpdating || !canRefresh}
          onPress={() => void handleCheckForUpdates()}
        />
        {checkError ? (
          <Text
            selectable
            accessibilityRole="alert"
            textRole="footnote"
            className="px-4 pb-3 text-danger-foreground"
          >
            {checkError}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
