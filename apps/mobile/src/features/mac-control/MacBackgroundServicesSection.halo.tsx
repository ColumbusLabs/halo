import { HALO_MAC_AGENT_VERSION, type HaloMacServices } from "@t3tools/contracts/haloMacAgent.halo";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { SettingsSection } from "../settings/components/SettingsSection";

const SYNC_LOG_MESSAGE = "Notification watcher synchronized";

export function MacBackgroundServicesSection(props: { readonly services: HaloMacServices }) {
  const gt = useGT();
  const messages = useMessages();
  const now = useNowMinuteMs();
  const { pushWatcher, agentVersion } = props.services;

  const watcherStatusText = !pushWatcher.installed
    ? gt`Not installed`
    : !pushWatcher.running
      ? gt`Stopped`
      : pushWatcher.lastSynchronizedAt !== null
        ? gt`Running · synced ${{
            time: formatCompactRelativeTime(
              new Date(pushWatcher.lastSynchronizedAt).toISOString(),
              messages,
              now,
            ),
          }}`
        : gt`Running`;

  const showLogLine =
    pushWatcher.lastLogLine !== null &&
    pushWatcher.lastLogLine.length > 0 &&
    pushWatcher.lastLogLine !== SYNC_LOG_MESSAGE;

  const updateAvailable = agentVersion !== undefined && agentVersion < HALO_MAC_AGENT_VERSION;

  return (
    <SettingsSection
      title={gt`Background services`}
      footer={gt`Install or update the notification watcher on your Mac with “pnpm halo:push:install”.`}
    >
      <View className="gap-1.5 px-4 py-3.5">
        <View className="flex-row items-center justify-between gap-3">
          <View className="min-w-0 flex-row items-center gap-2.5">
            <ConnectionStatusDot
              state={pushWatcher.running ? "connected" : "available"}
              pulse={false}
              size={8}
            />
            <Text className="font-t3-medium text-base text-foreground">
              {gt`Notification watcher`}
            </Text>
          </View>
          <Text textRole="footnote" className="shrink text-right text-foreground-muted">
            {watcherStatusText}
          </Text>
        </View>
        {showLogLine ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {pushWatcher.lastLogLine}
          </Text>
        ) : null}
      </View>

      {agentVersion !== undefined ? (
        <View>
          <View className="ml-4 border-t border-border-subtle" />
          <View className="gap-1.5 px-4 py-3.5">
            <View className="flex-row items-center justify-between gap-3">
              <Text className="font-t3-medium text-base text-foreground">{gt`Mac helper`}</Text>
              <Text textRole="footnote" className="tabular-nums text-foreground-muted">
                {`v${agentVersion}`}
              </Text>
            </View>
            {updateAvailable ? (
              <Text className="text-xs text-foreground-muted">
                {gt`Update available. Open Halo on your Mac to update it.`}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </SettingsSection>
  );
}
