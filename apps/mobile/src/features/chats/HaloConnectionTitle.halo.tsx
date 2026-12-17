import { useGT } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Animated, AppState, Easing, Pressable, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useDeadlinePassed } from "../../lib/clock";
import { triggerSoftHaptic } from "../../lib/haloButtonFeedback.halo";
import { useWorkspaceState } from "../../state/workspace";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { useWorkspaceConnectionStatus } from "../home/WorkspaceConnectionTitle";
import {
  deriveHaloConnectionStatus,
  HALO_STRUGGLING_AFTER_MS,
  HALO_SYNC_SHOW_DELAY_MS,
  type HaloConnectionStatus,
  type HaloConnectionStatusKind,
} from "./haloConnectionStatus.halo";

const TITLE_HEIGHT = 44;
const STATUS_HEIGHT = 16;
const BRAND_LIFT = 8;
const TRANSITION_MS = 220;
/** The glass button group is wider than the 44pt per button the header reserves beside a title. */
const GLASS_GROUP_EXTRA = 44;

function useHaloConnectionStatus() {
  // The workspace's own status decides whether there is one, after hiding brief reconnects.
  const reported = useWorkspaceConnectionStatus() !== null;
  const { state, environments } = useWorkspaceState();
  const [since, setSince] = useState<number | null>(() => (reported ? Date.now() : null));
  if (reported !== (since !== null)) {
    // oxlint-disable-next-line react/purity -- Reads the clock only in the render-phase adjustment that runs when the status appears.
    setSince(reported ? Date.now() : null);
  }
  const restart = () => setSince((current) => (current === null ? null : Date.now()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState, so time spent in the background does not count as a struggling reconnect
  useEffect(() => {
    let backgrounded = false;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") backgrounded = true;
      if (next !== "active" || !backgrounded) return;
      backgrounded = false;
      setSince((current) => (current === null ? null : Date.now()));
    });
    return () => subscription.remove();
  }, []);
  const syncDue = useDeadlinePassed(since === null ? null : since + HALO_SYNC_SHOW_DELAY_MS);
  const struggling = useDeadlinePassed(since === null ? null : since + HALO_STRUGGLING_AFTER_MS);
  const derived = reported ? deriveHaloConnectionStatus({ state, environments, struggling }) : null;
  return { status: derived?.kind === "syncing" && !syncDue ? null : derived, restart };
}

function StatusIcon(props: { readonly kind: HaloConnectionStatusKind }) {
  if (props.kind === "reconnecting" || props.kind === "syncing") {
    return (
      <View className="h-3 w-3 items-center justify-center">
        <AppActivityIndicator
          colorClassName="accent-icon-muted"
          size="small"
          style={{ transform: [{ scale: 0.6 }] }}
        />
      </View>
    );
  }
  return (
    <SymbolView
      name={props.kind === "unreachable" ? "arrow.clockwise" : "wifi.slash"}
      size={11}
      tintColorClassName={
        props.kind === "unreachable" ? "accent-warning-foreground" : "accent-icon-muted"
      }
      type="monochrome"
    />
  );
}

/**
 * The Chats title on iPhone. The brand stays put and the connection status slides in under it, so
 * a reconnect neither replaces the title nor runs under the header's buttons.
 */
export function HaloConnectionTitle(props: {
  readonly brand: ReactNode;
  readonly maxWidth: number;
  readonly onOpenEnvironments: () => void;
}) {
  const gt = useGT();
  const reducedMotion = useReducedMotion();
  const retryEnvironment = useRetryEnvironment();
  const { status, restart } = useHaloConnectionStatus();
  // The last status keeps its text while it fades out.
  const [shown, setShown] = useState<HaloConnectionStatus | null>(status);
  if (status !== null && status.kind !== shown?.kind) setShown(status);
  const visible = status !== null;
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Animated transition when the status appears or clears
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: reducedMotion ? 0 : TRANSITION_MS,
      easing: Easing.out(Easing.cubic),
      // A native-driver animation blanks views hosted in the native header.
      useNativeDriver: false,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setShown(null);
    });
    return () => animation.stop();
  }, [progress, reducedMotion, visible]);

  const labels: Record<HaloConnectionStatusKind, string> = {
    offline: gt`You are offline`,
    reconnecting: gt`Reconnecting...`,
    unreachable: gt`Not connected. Tap to retry`,
    syncing: gt`Syncing threads...`,
    blocked: gt`Connection failed`,
    disconnected: gt`Not connected`,
  };
  const retries = (status?.retryIds.length ?? 0) > 0;

  return (
    <View
      style={{ width: Math.max(0, props.maxWidth - GLASS_GROUP_EXTRA), height: TITLE_HEIGHT }}
      className="justify-center"
    >
      <Animated.View
        style={{
          flexDirection: "row",
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0, -BRAND_LIFT],
              }),
            },
          ],
        }}
      >
        {props.brand}
      </Animated.View>
      {shown === null ? null : (
        <Animated.View
          pointerEvents={visible ? "auto" : "none"}
          style={{ position: "absolute", left: 0, right: 0, bottom: 1, opacity: progress }}
        >
          <Pressable
            accessibilityRole={status?.kind === "syncing" ? "text" : "button"}
            accessibilityLabel={labels[shown.kind]}
            accessibilityHint={
              status?.kind === "syncing"
                ? undefined
                : retries
                  ? gt`Retry now`
                  : gt`Opens environment settings`
            }
            accessibilityActions={
              retries
                ? [{ name: "openEnvironments", label: gt`Opens environment settings` }]
                : undefined
            }
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "openEnvironments") props.onOpenEnvironments();
            }}
            accessibilityLiveRegion="polite"
            disabled={status === null || status.kind === "syncing"}
            // Reaches over the brand, so the whole title is the target.
            hitSlop={{ top: TITLE_HEIGHT - STATUS_HEIGHT, bottom: 4, right: 8 }}
            onPress={() => {
              if (!retries) return props.onOpenEnvironments();
              triggerSoftHaptic();
              restart();
              for (const environmentId of status!.retryIds) void retryEnvironment(environmentId);
            }}
            onLongPress={props.onOpenEnvironments}
            className="flex-row items-center gap-1.5 self-start active:opacity-60"
            style={{ height: STATUS_HEIGHT, maxWidth: "100%" }}
          >
            <StatusIcon kind={shown.kind} />
            <Text
              allowFontScaling={false}
              className="shrink font-t3-medium text-[12px] leading-[16px] text-foreground-muted"
              numberOfLines={1}
            >
              {labels[shown.kind]}
            </Text>
          </Pressable>
        </Animated.View>
      )}
    </View>
  );
}
