import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { memo, useCallback, useEffect, useRef } from "react";
import { AppState, Platform, StyleSheet, View, type NativeScrollEvent } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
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
import {
  INITIAL_PULL_NEW_CHAT_STATE,
  isPullNewChatEligible,
  type PullNewChatScrollMetrics,
  type PullNewChatState,
  transitionPullNewChat,
} from "./pullNewChat.halo";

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

function triggerPullNewChatHaptic(): void {
  const impactAsync = Haptics.impactAsync;
  const lightStyle = Haptics.ImpactFeedbackStyle?.Light;
  if (typeof impactAsync !== "function" || lightStyle === undefined) {
    return;
  }
  try {
    const result = impactAsync(lightStyle);
    if (result && typeof result.catch === "function") {
      void result.catch(() => undefined);
    }
  } catch {
    // Native haptics are unavailable in some test or simulator environments.
  }
}

function toScrollMetrics(nativeEvent: NativeScrollEvent): PullNewChatScrollMetrics {
  return {
    offsetY: nativeEvent.contentOffset?.y ?? Number.NaN,
    contentHeight: nativeEvent.contentSize?.height ?? Number.NaN,
    viewportHeight: nativeEvent.layoutMeasurement?.height ?? Number.NaN,
    insetTop: nativeEvent.contentInset?.top ?? 0,
    insetBottom: nativeEvent.contentInset?.bottom ?? 0,
  };
}

export interface HaloPullNewChatVisuals {
  readonly progress: SharedValue<number>;
  readonly overscroll: SharedValue<number>;
  readonly armed: SharedValue<boolean>;
}

export interface HaloPullNewChatController {
  readonly visuals: HaloPullNewChatVisuals;
  readonly onScrollBeginDrag: (nativeEvent: NativeScrollEvent) => void;
  readonly onScroll: (nativeEvent: NativeScrollEvent) => void;
  readonly onScrollEndDrag: (nativeEvent?: NativeScrollEvent) => void;
  readonly onMomentumScrollBegin: () => void;
}

export function useHaloPullNewChat(options: {
  readonly threadKey: string;
  readonly focused: boolean;
  readonly ready: boolean;
  readonly hasConversation: boolean;
  readonly reduceMotion: boolean;
}): HaloPullNewChatController {
  const isIos = Platform.OS === "ios";
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const { progress: keyboardProgress } = useReanimatedKeyboardAnimation();

  const progress = useSharedValue(0);
  const overscroll = useSharedValue(0);
  const armed = useSharedValue(false);

  const stateRef = useRef<PullNewChatState>(INITIAL_PULL_NEW_CHAT_STATE);
  const previousThreadKeyRef = useRef(options.threadKey);

  const isEligibleNow = () => {
    const kb = keyboardProgress.get();
    const keyboardMoving = kb > 0 && kb < 1;
    return isPullNewChatEligible({
      ios: isIos,
      focused: options.focused,
      ready: options.ready,
      hasConversation: options.hasConversation,
      keyboardMoving,
    });
  };

  const resetVisualsImmediately = useCallback(() => {
    cancelAnimation(progress);
    cancelAnimation(overscroll);
    progress.set(0);
    overscroll.set(0);
    armed.set(false);
  }, [armed, overscroll, progress]);

  const fadeOutVisuals = (keepBadgeWhileFading: boolean) => {
    cancelAnimation(progress);
    cancelAnimation(overscroll);
    if (options.reduceMotion) {
      progress.set(0);
      overscroll.set(0);
      armed.set(false);
      return;
    }
    if (keepBadgeWhileFading) {
      overscroll.set(
        withTiming(
          0,
          { duration: RELEASE_FADE_MS, easing: Easing.out(Easing.cubic) },
          (finished) => {
            "worklet";
            if (finished) {
              progress.set(0);
              armed.set(false);
            }
          },
        ),
      );
      return;
    }
    armed.set(false);
    progress.set(withTiming(0, { duration: RELEASE_FADE_MS, easing: Easing.out(Easing.cubic) }));
    overscroll.set(withTiming(0, { duration: RELEASE_FADE_MS, easing: Easing.out(Easing.cubic) }));
  };

  const resetState = useCallback(
    (type: "blur" | "cancel" | "thread-change") => {
      stateRef.current = transitionPullNewChat(stateRef.current, { type }).state;
      resetVisualsImmediately();
    },
    [resetVisualsImmediately],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets the imperative pull gesture on blur, thread switch, or eligibility loss
  useEffect(() => {
    if (!isIos) return;
    if (previousThreadKeyRef.current !== options.threadKey) {
      previousThreadKeyRef.current = options.threadKey;
      resetState("thread-change");
      return;
    }
    if (!options.focused) {
      resetState("blur");
      return;
    }
    if (!options.ready || !options.hasConversation) {
      resetState("cancel");
    }
  }, [
    isIos,
    options.threadKey,
    options.focused,
    options.ready,
    options.hasConversation,
    resetState,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels an in-flight pull if iOS backgrounds or interrupts the app
  useEffect(() => {
    if (!isIos) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        resetState("cancel");
      }
    });
    return () => {
      subscription.remove();
      resetState("cancel");
    };
  }, [isIos, resetState]);

  const cancelForKeyboardMotion = () => {
    if (stateRef.current.dragging || stateRef.current.overscroll > 0 || stateRef.current.armed) {
      resetState("cancel");
    }
  };

  useAnimatedReaction(
    () => (isIos ? keyboardProgress.value : 0),
    (current, previous) => {
      if (!isIos || previous === null || current === previous) return;
      if (overscroll.value > 0 || progress.value > 0 || armed.value) {
        cancelAnimation(progress);
        cancelAnimation(overscroll);
        progress.set(0);
        overscroll.set(0);
        armed.set(false);
      }
      runOnJS(cancelForKeyboardMotion)();
    },
    [isIos],
  );

  const onScrollBeginDrag = (nativeEvent: NativeScrollEvent) => {
    if (!isIos) return;
    const wasDragging = stateRef.current.dragging;
    const next = transitionPullNewChat(stateRef.current, {
      type: "begin-drag",
      eligible: isEligibleNow(),
      metrics: toScrollMetrics(nativeEvent),
    });
    stateRef.current = next.state;
    if (!wasDragging) {
      resetVisualsImmediately();
    }
  };

  const onScroll = (nativeEvent: NativeScrollEvent) => {
    if (!isIos || !stateRef.current.dragging) return;
    const next = transitionPullNewChat(stateRef.current, {
      type: "scroll",
      eligible: isEligibleNow(),
      metrics: toScrollMetrics(nativeEvent),
    });
    stateRef.current = next.state;
    if (!next.state.dragging) {
      resetVisualsImmediately();
      return;
    }
    cancelAnimation(progress);
    cancelAnimation(overscroll);
    overscroll.set(next.state.overscroll);
    progress.set(next.state.progress);
    armed.set(next.state.armed);
  };

  const onScrollEndDrag = (nativeEvent?: NativeScrollEvent) => {
    if (!isIos) return;
    const hadVisual =
      stateRef.current.overscroll > 0 || stateRef.current.progress > 0 || stateRef.current.armed;
    const next = transitionPullNewChat(stateRef.current, {
      type: "end-drag",
      eligible: isEligibleNow(),
      ...(nativeEvent ? { metrics: toScrollMetrics(nativeEvent) } : {}),
    });
    stateRef.current = next.state;
    if (next.action === "open-new-chat") {
      fadeOutVisuals(true);
      triggerPullNewChatHaptic();
      startNewTask();
      return;
    }
    if (hadVisual) {
      fadeOutVisuals(false);
    }
  };

  const onMomentumScrollBegin = () => {
    if (!isIos) return;
    const wasDragging = stateRef.current.dragging;
    stateRef.current = transitionPullNewChat(stateRef.current, { type: "momentum-begin" }).state;
    if (wasDragging) {
      fadeOutVisuals(false);
    }
  };

  return {
    visuals: { progress, overscroll, armed },
    onScrollBeginDrag,
    onScroll,
    onScrollEndDrag,
    onMomentumScrollBegin,
  };
}

export const HaloPullNewChatOverlay = memo(function HaloPullNewChatOverlay(props: {
  readonly visuals: HaloPullNewChatVisuals;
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
  const { progress, overscroll, armed } = props.visuals;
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
    strokeDashoffset: RING_CIRCUMFERENCE * (1 - progress.value),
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
