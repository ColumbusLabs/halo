import type {
  HaloMacAppAction,
  HaloMacAppId,
  HaloMacAppStatus,
  HaloMacMemoryPressure,
} from "@t3tools/contracts/haloMacAgent.halo";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { MacBackgroundServicesSection } from "./MacBackgroundServicesSection.halo";
import { formatUptime, parseMacAgentPairingInput } from "./macAgentApi.halo";
import type { SavedMacAgentCredentials } from "./macAgentStorage.halo";
import {
  useMacControl,
  type MacConnectionSource,
  type MacControlBusyAction,
} from "./useMacControl.halo";

function pressureTone(pressure: HaloMacMemoryPressure): "normal" | "warning" | "danger" {
  if (pressure === "critical") return "danger";
  if (pressure === "warning") return "warning";
  return "normal";
}

function usageTone(ratio: number | null): "normal" | "warning" | "danger" {
  if (ratio === null) return "normal";
  if (ratio >= 0.9) return "danger";
  if (ratio >= 0.75) return "warning";
  return "normal";
}

function MeterBar(props: {
  readonly ratio: number | null;
  readonly tone: "normal" | "warning" | "danger";
}) {
  const pct = props.ratio === null ? 0 : Math.max(0, Math.min(100, Math.round(props.ratio * 100)));
  const fillClass =
    props.tone === "danger" ? "bg-danger" : props.tone === "warning" ? "bg-warning" : "bg-primary";
  return (
    <View className="h-2.5 w-full overflow-hidden rounded-full bg-subtle-strong">
      <View className={cn("h-full rounded-full", fillClass)} style={{ width: `${pct}%` }} />
    </View>
  );
}

function MacAppControlRow(props: {
  readonly app: HaloMacAppStatus;
  readonly busyAction: MacControlBusyAction | null;
  readonly disabled: boolean;
  readonly forceCloseDisabled?: boolean;
  readonly onAction: (appId: HaloMacAppId, action: HaloMacAppAction) => void;
}) {
  const gt = useGT();
  const opening = props.busyAction?.appId === props.app.id && props.busyAction.action === "open";
  const closing =
    props.busyAction?.appId === props.app.id && props.busyAction.action === "force-close";
  const anyBusy = props.busyAction !== null;

  const statusText = !props.app.installed
    ? gt`Not installed`
    : props.app.running
      ? gt`Running`
      : gt`Stopped`;

  return (
    <View className="gap-3 px-4 py-3.5">
      <View className="flex-row items-center justify-between gap-3">
        <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
          <ConnectionStatusDot
            state={props.app.running ? "connected" : "available"}
            pulse={false}
            size={8}
          />
          <View className="min-w-0 flex-1">
            <Text className="font-t3-medium text-base text-foreground">{props.app.name}</Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {statusText}
            </Text>
          </View>
        </View>
        <View className="flex-row items-center gap-2">
          <Button
            size="compact"
            tone={props.app.running ? "secondary" : "primary"}
            icon="play.fill"
            label={gt`Open`}
            loading={opening}
            disabled={props.disabled || anyBusy || !props.app.installed}
            onPress={() => props.onAction(props.app.id, "open")}
          />
          <Button
            size="compact"
            tone="danger"
            icon="xmark.circle"
            label={gt`Force close`}
            loading={closing}
            disabled={
              props.disabled || Boolean(props.forceCloseDisabled) || anyBusy || !props.app.running
            }
            onPress={() => props.onAction(props.app.id, "force-close")}
          />
        </View>
      </View>
    </View>
  );
}

function connectionDotState(source: MacConnectionSource) {
  switch (source) {
    case "tailscale-agent":
    case "halo-server":
      return "connected" as const;
    case "offline":
      return "offline" as const;
    case "unconfigured":
      return "available" as const;
  }
}

type PairingFormMode = "closed" | "edit" | "add";

function MacPairingSection(props: {
  readonly credentials: SavedMacAgentCredentials | null;
  readonly credentialsLoaded: boolean;
  readonly haloConnected: boolean;
  readonly suggestedTailscaleUrl: string | null;
  readonly savePairing: (
    next: SavedMacAgentCredentials,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly forgetPairing: () => Promise<void>;
}) {
  const gt = useGT();
  const [pairingMode, setPairingMode] = useState<PairingFormMode>("closed");
  const [urlOrJson, setUrlOrJson] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Guards async pairing submission state updates after target switch or unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isAddingAnother = pairingMode === "add";
  const showPairingForm =
    pairingMode !== "closed" ||
    (!props.credentials && !props.haloConnected && props.credentialsLoaded);

  const toggleEditForm = () => {
    setPairingError(null);
    if (pairingMode === "edit") {
      setPairingMode("closed");
      return;
    }
    setUrlOrJson(props.credentials?.baseUrl ?? props.suggestedTailscaleUrl ?? "");
    setTokenInput("");
    setPairingMode("edit");
  };

  const toggleAddForm = () => {
    setPairingError(null);
    if (pairingMode === "add") {
      setPairingMode("closed");
      return;
    }
    setUrlOrJson("");
    setTokenInput("");
    setPairingMode("add");
  };

  const submitPairing = async () => {
    const fallbackUrl = isAddingAnother ? "" : (props.suggestedTailscaleUrl ?? "");
    const parsed = parseMacAgentPairingInput(urlOrJson || fallbackUrl, tokenInput);
    if (!parsed) {
      setPairingError(
        gt`Enter your Mac’s Tailscale URL and token (or paste the Pair JSON printed on your Mac).`,
      );
      return;
    }
    setPairingBusy(true);
    setPairingError(null);
    const result = await props.savePairing(parsed);
    if (!mountedRef.current) return;
    setPairingBusy(false);
    if (result.ok) {
      setUrlOrJson("");
      setTokenInput("");
      setPairingMode("closed");
    } else {
      setPairingError(result.error ?? gt`Could not connect to Mac agent.`);
    }
  };

  const confirmForget = () => {
    Dialog.confirm({
      title: gt`Remove Tailscale Mac agent?`,
      message: gt`Removes the saved Mac agent URL and token from this device’s Keychain.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void props.forgetPairing();
      },
    });
  };

  return (
    <SettingsSection
      title={gt`Tailscale background agent`}
      footer={gt`Install on your Mac with “vp run halo:mac-agent:install” so this screen works over Tailscale even when Halo is closed.`}
    >
      <View className="gap-3 px-4 py-3.5">
        {props.credentials ? (
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Paired endpoint`}
              </Text>
              <Text className="text-sm text-foreground" numberOfLines={1}>
                {props.credentials.baseUrl}
              </Text>
            </View>
            <View className="flex-row items-center gap-3">
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={toggleAddForm}
                className="active:opacity-70"
              >
                <Text textRole="footnote" className="font-t3-medium text-primary-text">
                  {pairingMode === "add" ? gt`Done` : gt`Add Mac`}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={toggleEditForm}
                className="active:opacity-70"
              >
                <Text textRole="footnote" className="font-t3-medium text-primary-text">
                  {pairingMode === "edit" ? gt`Done` : gt`Edit`}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View className="flex-row items-center justify-between gap-3">
            <Text textRole="footnote" className="flex-1 text-foreground-muted">
              {props.haloConnected
                ? gt`Auto-pairs once the Mac agent is installed on your Mac.`
                : gt`Pair directly with your Mac’s Tailscale agent to check CPU/RAM and open Halo while it’s closed.`}
            </Text>
            {!showPairingForm ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={toggleEditForm}
                className="active:opacity-70"
              >
                <Text textRole="footnote" className="font-t3-medium text-primary-text">
                  {gt`Pair`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}

        {showPairingForm ? (
          <View className="gap-3 border-t border-border-subtle pt-3">
            <TextInput
              value={urlOrJson}
              onChangeText={setUrlOrJson}
              autoCorrect={false}
              autoCapitalize="none"
              autoComplete="off"
              textContentType="none"
              editable={!pairingBusy}
              accessibilityLabel={gt`Tailscale URL or Pair JSON`}
              placeholder={
                isAddingAnother
                  ? "https://your-mac.ts.net/_halo-mac"
                  : (props.suggestedTailscaleUrl ?? "https://your-mac.ts.net/_halo-mac")
              }
              placeholderTextColorClassName="accent-foreground-muted"
              className="min-h-11 rounded-xl bg-subtle px-3.5 text-sm text-foreground"
            />
            {!urlOrJson.trim().startsWith("{") ? (
              <TextInput
                value={tokenInput}
                onChangeText={setTokenInput}
                autoCorrect={false}
                autoCapitalize="none"
                autoComplete="off"
                textContentType="none"
                secureTextEntry
                editable={!pairingBusy}
                accessibilityLabel={gt`Agent token`}
                placeholder={gt`Agent token (from halo:mac-agent:status --show-token)`}
                placeholderTextColorClassName="accent-foreground-muted"
                className="min-h-11 rounded-xl bg-subtle px-3.5 text-sm text-foreground"
              />
            ) : null}
            {pairingError ? (
              <Text textRole="footnote" className="text-danger-foreground">
                {pairingError}
              </Text>
            ) : null}
            <View className="flex-row items-center gap-2">
              <Button
                size="compact"
                tone="contrast"
                label={gt`Test & Save`}
                loading={pairingBusy}
                onPress={() => void submitPairing()}
              />
              {props.credentials && !isAddingAnother ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Forget`}
                  disabled={pairingBusy}
                  onPress={confirmForget}
                />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

export function SettingsMacControlRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const mac = useMacControl();

  const cpuRatio = mac.status?.cpuUtilization ?? null;
  const cpuPctText = cpuRatio === null ? "--" : `${Math.round(cpuRatio * 100)}%`;

  const ramRatio =
    mac.status && mac.status.totalMemoryBytes > 0
      ? mac.status.usedMemoryBytes / mac.status.totalMemoryBytes
      : null;
  const ramPctText = ramRatio === null ? "--" : `${Math.round(ramRatio * 100)}%`;
  const memPressure = mac.status?.memoryPressure ?? "unknown";
  const memPressureLabel =
    memPressure === "critical"
      ? gt`Critical pressure`
      : memPressure === "warning"
        ? gt`High pressure`
        : memPressure === "normal"
          ? gt`Normal`
          : gt`Unknown`;
  const memTone =
    memPressure === "critical" || memPressure === "warning"
      ? pressureTone(memPressure)
      : usageTone(ramRatio);

  const diskRatio =
    mac.status &&
    mac.status.diskFreeBytes !== null &&
    mac.status.diskTotalBytes !== null &&
    mac.status.diskTotalBytes > 0
      ? (mac.status.diskTotalBytes - mac.status.diskFreeBytes) / mac.status.diskTotalBytes
      : null;

  const sourceLabel =
    mac.source === "tailscale-agent"
      ? gt`Tailscale agent · works with Halo closed`
      : mac.source === "halo-server"
        ? gt`Connected via Halo · install agent for offline use`
        : mac.source === "offline"
          ? gt`Tailscale agent unreachable`
          : gt`Not paired`;

  const controlsDisabled =
    mac.status === null || (mac.source !== "tailscale-agent" && mac.source !== "halo-server");

  const activeTargetKey = mac.selectedTarget?.key ?? "empty";

  return (
    <SettingsScreen
      title={gt`Mac`}
      actions={[
        {
          accessibilityLabel: gt`Refresh Mac status`,
          icon: "arrow.clockwise",
          onPress: mac.refresh,
        },
      ]}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
        refreshControl={<RefreshControl refreshing={mac.refreshing} onRefresh={mac.refresh} />}
      >
        {/* Mac selector when multiple Macs are paired or connected */}
        {mac.targets.length > 1 && mac.selectedTarget ? (
          mac.targets.length <= 3 ? (
            <SegmentedControl
              options={mac.targets.map((target) => ({
                value: target.key,
                label: target.label,
                accessibilityLabel: target.label,
              }))}
              selected={mac.selectedTarget.key}
              onSelect={mac.selectTarget}
              role="tab"
            />
          ) : (
            <SettingsSection>
              <SettingsSelectRow
                label={gt`Mac`}
                value={mac.selectedTarget.label}
                actions={mac.targets.map((target) => ({
                  id: target.key,
                  title: target.label,
                  state:
                    target.key === mac.selectedTarget?.key ? ("on" as const) : ("off" as const),
                }))}
                onSelect={(id) => {
                  const match = mac.targets.find((target) => target.key === id);
                  if (match) mac.selectTarget(match.key);
                }}
              />
            </SettingsSection>
          )
        ) : null}

        {/* Host connection card */}
        <SettingsSection>
          <View className="gap-2 px-4 py-3.5">
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
                <SymbolView
                  name="laptopcomputer"
                  size={20}
                  tintColorClassName="accent-foreground"
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
                    {mac.status?.hostname ??
                      mac.selectedTarget?.label ??
                      mac.credentials?.label ??
                      gt`Your Mac`}
                  </Text>
                  <View className="mt-0.5 flex-row items-center gap-1.5">
                    <ConnectionStatusDot
                      state={connectionDotState(mac.source)}
                      pulse={false}
                      size={7}
                    />
                    <Text textRole="footnote" className="shrink text-foreground-muted">
                      {sourceLabel}
                    </Text>
                  </View>
                </View>
              </View>
              {mac.status ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {gt`Up ${{ uptime: formatUptime(mac.status.uptimeSeconds) }}`}
                </Text>
              ) : null}
            </View>
            {mac.actionNotice ? (
              <Text textRole="footnote" className="text-primary-text">
                {mac.actionNotice}
              </Text>
            ) : null}
            {mac.error ? (
              <Text textRole="footnote" className="text-danger-foreground">
                {mac.error}
              </Text>
            ) : null}
          </View>
        </SettingsSection>

        {/* Live CPU, RAM & Disk */}
        {mac.loading && !mac.status ? (
          <View className="items-center py-6">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : mac.status ? (
          <SettingsSection title={gt`Live usage`}>
            <View className="gap-4 px-4 py-4">
              {/* CPU */}
              <View className="gap-2">
                <View className="flex-row items-baseline justify-between gap-2">
                  <View className="flex-row items-baseline gap-2">
                    <Text className="font-t3-medium text-base text-foreground">{gt`CPU`}</Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {gt`${{ cores: String(mac.status.cpuCount) }} cores`}
                    </Text>
                  </View>
                  <Text className="font-t3-bold text-base tabular-nums text-foreground">
                    {cpuPctText}
                  </Text>
                </View>
                <MeterBar ratio={cpuRatio} tone={usageTone(cpuRatio)} />
              </View>

              {/* RAM */}
              <View className="gap-2 border-t border-border-subtle pt-4">
                <View className="flex-row items-baseline justify-between gap-2">
                  <View className="flex-row items-baseline gap-2">
                    <Text className="font-t3-medium text-base text-foreground">{gt`Memory`}</Text>
                    <Text
                      textRole="footnote"
                      className={cn(
                        memPressure === "critical"
                          ? "text-danger-foreground"
                          : memPressure === "warning"
                            ? "text-warning-foreground"
                            : "text-foreground-muted",
                      )}
                    >
                      {memPressureLabel}
                    </Text>
                  </View>
                  <Text className="font-t3-bold text-base tabular-nums text-foreground">
                    {ramPctText}
                  </Text>
                </View>
                <MeterBar ratio={ramRatio} tone={memTone} />
                <View className="flex-row items-center justify-between gap-2">
                  <Text textRole="footnote" className="tabular-nums text-foreground-muted">
                    {gt`${{ used: formatBytes(mac.status.usedMemoryBytes) }} / ${{ total: formatBytes(mac.status.totalMemoryBytes) }} used`}
                  </Text>
                  <Text textRole="footnote" className="tabular-nums text-foreground-muted">
                    {gt`${{ free: formatBytes(mac.status.availableMemoryBytes) }} free`}
                  </Text>
                </View>
              </View>

              {/* Disk */}
              {mac.status.diskFreeBytes !== null && mac.status.diskTotalBytes !== null ? (
                <View className="gap-2 border-t border-border-subtle pt-4">
                  <View className="flex-row items-baseline justify-between gap-2">
                    <Text className="font-t3-medium text-base text-foreground">{gt`Storage`}</Text>
                    <Text textRole="footnote" className="tabular-nums text-foreground-muted">
                      {gt`${{ free: formatBytes(mac.status.diskFreeBytes) }} free of ${{ total: formatBytes(mac.status.diskTotalBytes) }}`}
                    </Text>
                  </View>
                  <MeterBar ratio={diskRatio} tone={usageTone(diskRatio)} />
                </View>
              ) : null}
            </View>
          </SettingsSection>
        ) : null}

        {/* One-tap Open & Force Close */}
        {mac.status ? (
          <SettingsSection
            title={gt`Desktop apps`}
            footer={gt`Tap Open to launch or focus an app on your Mac. Tap Force close to immediately terminate it.`}
          >
            {mac.status.apps.map((app, index) => (
              <View key={app.id}>
                {index > 0 ? <View className="ml-4 border-t border-border-subtle" /> : null}
                <MacAppControlRow
                  app={app}
                  busyAction={mac.busyAction}
                  disabled={controlsDisabled}
                  forceCloseDisabled={app.id === "halo" && mac.source !== "tailscale-agent"}
                  onAction={(appId, action) => void mac.triggerAppAction(appId, action)}
                />
              </View>
            ))}
            {mac.actionError ? (
              <Text textRole="footnote" className="px-4 pb-3.5 text-danger-foreground">
                {mac.actionError}
              </Text>
            ) : null}
          </SettingsSection>
        ) : null}

        {/* Background services */}
        {mac.status?.services ? (
          <MacBackgroundServicesSection services={mac.status.services} />
        ) : null}

        {/* Tailscale Agent Setup & Offline Pairing (keyed per Mac so forms/errors reset on switch) */}
        <MacPairingSection
          key={activeTargetKey}
          credentials={mac.credentials}
          credentialsLoaded={mac.credentialsLoaded}
          haloConnected={mac.haloConnected}
          suggestedTailscaleUrl={mac.suggestedTailscaleUrl}
          savePairing={mac.savePairing}
          forgetPairing={mac.forgetPairing}
        />
      </ScrollView>
    </SettingsScreen>
  );
}
