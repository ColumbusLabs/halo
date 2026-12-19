import { useGT } from "gt-react-native";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { PULL_NEW_CHAT_THRESHOLD } from "./pullNewChat.halo";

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
