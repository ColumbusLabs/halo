import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, View, type NativeScrollEvent } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  runOnJS,
  type SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { createNewChatPull, PULL_NEW_CHAT_THRESHOLD } from "./pullNewChat.halo";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const RING_SIZE = 34;
const RING_STROKE_WIDTH = 2.5;
const RING_CENTER = RING_SIZE / 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE_WIDTH) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const BLUE_LIGHT = "#007AFF";
const BLUE_DARK = "#0A84FF";
const FADE_IN_START_PT = 10;
const FADE_IN_SPAN_PT = 32;
const MAX_PULL_LIFT_PT = 128;
const RELEASE_FADE_MS = 150;

export function useHaloPullNewChat(options: {
  readonly threadKey: string;
  readonly focused: boolean;
  readonly ready: boolean;
  readonly hasConversation: boolean;
  readonly reduceMotion: boolean;
}) {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const enabled =
    Platform.OS === "ios" && options.focused && options.ready && options.hasConversation;
  const activeThread = enabled ? options.threadKey : null;
  const { progress: keyboardProgress } = useReanimatedKeyboardAnimation();
  const [drag] = useState(createNewChatPull);
  const overscroll = useSharedValue(0);
  const draggingPull = useRef(false);
  const cancel = useCallback(() => {
    drag.cancel();
    draggingPull.current = false;
    overscroll.set(0);
  }, [drag, overscroll]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interrupt native drags on background, blur and route replacement
  useEffect(() => {
    if (activeThread === null) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancel();
    });
    return () => {
      subscription.remove();
      cancel();
    };
  }, [activeThread, cancel]);

  useAnimatedReaction(
    () => enabled && keyboardProgress.value > 0 && keyboardProgress.value < 1,
    (moving, previous) => {
      if (moving && !previous) runOnJS(cancel)();
    },
  );

  const keyboardMoving = () => {
    const value = keyboardProgress.get();
    return value > 0 && value < 1;
  };
  return {
    overscroll,
    onMomentumScrollBegin: drag.cancel,
    onScrollBeginDrag(event: NativeScrollEvent) {
      if (enabled && !keyboardMoving()) {
        overscroll.set(0);
        drag.begin(event);
      }
    },
    onScroll(event: NativeScrollEvent) {
      if (!enabled) return;
      const distance = drag.move(event);
      if (distance > 0) overscroll.set(distance);
      else if (draggingPull.current) overscroll.set(0);
      draggingPull.current = distance > 0;
    },
    onScrollEndDrag(event: NativeScrollEvent) {
      if (!enabled) return;
      const open = drag.release(event) && !keyboardMoving();
      if (draggingPull.current) {
        draggingPull.current = false;
        overscroll.set(options.reduceMotion ? 0 : withTiming(0, { duration: RELEASE_FADE_MS }));
      }
      if (open && startNewTask() === "draft") {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      }
    },
  };
}

export const HaloPullNewChatOverlay = memo(function HaloPullNewChatOverlay(props: {
  readonly overscroll: SharedValue<number>;
  readonly contentInsetEndAdjustment: SharedValue<number>;
  readonly keyboardOffset: number;
  readonly contentLeftInset: number;
  readonly contentRightInset: number;
  readonly themeAppearance: "light" | "dark";
  readonly reduceMotion: boolean;
}) {
  const gt = useGT();
  const { height: keyboardTranslation, progress: keyboardProgress } =
    useReanimatedKeyboardAnimation();
  const { overscroll } = props;
  const armed = useDerivedValue(() => overscroll.value >= PULL_NEW_CHAT_THRESHOLD);
  const { contentInsetEndAdjustment, keyboardOffset, reduceMotion } = props;

  const ringColor = props.themeAppearance === "dark" ? BLUE_DARK : BLUE_LIGHT;
  const trackColor = themeColorWithAlpha(ringColor, props.themeAppearance === "dark" ? 0.24 : 0.18);

  const armedProgress = useDerivedValue(() => {
    const target = armed.value ? 1 : 0;
    if (reduceMotion) return target;
    return withTiming(target, {
      duration: target === 1 ? 150 : 120,
      easing: Easing.out(Easing.cubic),
    });
  }, [reduceMotion]);

  const containerStyle = useAnimatedStyle(() => {
    const pull = overscroll.value;
    const opacity =
      pull <= FADE_IN_START_PT ? 0 : Math.min(1, (pull - FADE_IN_START_PT) / FADE_IN_SPAN_PT);
    const keyboardLift = Math.max(
      0,
      -(keyboardTranslation.value + keyboardProgress.value * keyboardOffset),
    );
    const translateY = reduceMotion
      ? 0
      : 8 - (Math.min(pull, MAX_PULL_LIFT_PT) / MAX_PULL_LIFT_PT) * 16;
    return {
      bottom: contentInsetEndAdjustment.value + keyboardLift + 4,
      opacity,
      transform: [{ translateY }],
    };
  }, [keyboardOffset, reduceMotion]);

  const progressCircleProps = useAnimatedProps(() => ({
    strokeDashoffset:
      RING_CIRCUMFERENCE * (1 - Math.min(1, overscroll.value / PULL_NEW_CHAT_THRESHOLD)),
  }));

  const filledBadgeStyle = useAnimatedStyle(() => {
    const amount = armedProgress.value;
    return {
      opacity: amount,
      transform: reduceMotion ? [] : [{ scale: 0.72 + 0.28 * amount }],
    };
  }, [reduceMotion]);

  const labelStyle = useAnimatedStyle(() => ({
    opacity: 0.72 + 0.28 * armedProgress.value,
  }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.container,
        { left: props.contentLeftInset, right: props.contentRightInset },
        containerStyle,
      ]}
    >
      <View style={styles.badgeBox}>
        <Svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
          <Circle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            stroke={trackColor}
            strokeWidth={RING_STROKE_WIDTH}
            fill="none"
          />
          <AnimatedCircle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            stroke={ringColor}
            strokeWidth={RING_STROKE_WIDTH}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeLinecap="round"
            rotation={-90}
            origin={`${RING_CENTER}, ${RING_CENTER}`}
            fill="none"
            animatedProps={progressCircleProps}
          />
        </Svg>
        <Animated.View
          style={[styles.filledBadge, { backgroundColor: ringColor }, filledBadgeStyle]}
        >
          <SymbolView name="square.and.pencil" size={16} weight="semibold" tintColor="#ffffff" />
        </Animated.View>
      </View>
      <Animated.View style={labelStyle}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          className="text-xs font-t3-medium text-foreground-muted"
        >
          {gt`New chat`}
        </Text>
      </Animated.View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  badgeBox: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  filledBadge: {
    position: "absolute",
    inset: 0,
    borderRadius: RING_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
