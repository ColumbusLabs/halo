import { useEffect, useId, useRef, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { cn } from "../../../lib/cn";
import { runHaloButtonFeedback } from "../../../lib/haloButtonFeedback.halo";
// oxlint-disable-next-line t3code/no-mobile-uniwind-theme-escape-hatches -- SVG gradient Stop requires a resolved theme color string.
import { useUniwindTheme } from "../../../lib/useUniwindTheme";
import type { HaloDockTab } from "./halo-phone-tabs";

const HALO_TAB_BACKDROP_TOP_BLEED = 24;
const SETTLE_SPRING = { damping: 16, stiffness: 320, mass: 0.7 } as const;
const GEAR_SPRING = { damping: 16, stiffness: 280, mass: 0.7 } as const;
const PILL_POP_SPRING = { damping: 14, stiffness: 360, mass: 0.65 } as const;
const PRESS_TIMING = { duration: 65, easing: Easing.out(Easing.quad) } as const;
const POP_TIMING = { duration: 95, easing: Easing.out(Easing.cubic) } as const;

/** Translucent progressive edge-darkening backdrop behind Halo's iPhone tab row. */
export function HaloTabBarBackdrop(props: {
  readonly selected: HaloDockTab;
  readonly height: number;
  readonly surface?: "screen" | "drawer" | undefined;
}) {
  const theme = useUniwindTheme();
  const useDrawerSurface =
    props.surface !== undefined ? props.surface === "drawer" : props.selected === "threads";
  const surfaceColor = String(useDrawerSurface ? theme["--color-drawer"] : theme["--color-screen"]);
  const gradientId = `halo-tab-bar-backdrop-${useId().replaceAll(":", "")}`;
  const totalHeight = props.height + HALO_TAB_BACKDROP_TOP_BLEED;

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: -HALO_TAB_BACKDROP_TOP_BLEED,
        height: totalHeight,
      }}
    >
      <Svg width="100%" height={totalHeight}>
        <Defs>
          <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={surfaceColor} stopOpacity={0} />
            <Stop offset="28%" stopColor={surfaceColor} stopOpacity={0.34} />
            <Stop offset="62%" stopColor={surfaceColor} stopOpacity={0.74} />
            <Stop offset="88%" stopColor={surfaceColor} stopOpacity={0.94} />
            <Stop offset="100%" stopColor={surfaceColor} stopOpacity={0.99} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

/** Tab button with soft haptics, a per-tab one-shot icon micro-animation, and an active pill pop. */
export function HaloAnimatedTabButton(props: {
  readonly tab: HaloDockTab;
  readonly active: boolean;
  readonly badge?: boolean;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const iconScale = useSharedValue(1);
  const iconScaleY = useSharedValue(1);
  const iconTranslateY = useSharedValue(0);
  const iconRotation = useSharedValue(0);
  const pillScale = useSharedValue(1);
  const gearAngleRef = useRef(0);
  const wasActiveRef = useRef(props.active);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives a one-shot UI-thread spring pop when the tab pill becomes active
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = props.active;
    if (props.active && !wasActive && !reducedMotion) {
      pillScale.set(
        withSequence(
          withTiming(0.92, { duration: 55, easing: Easing.out(Easing.quad) }),
          withSpring(1, PILL_POP_SPRING),
        ),
      );
    }
  }, [props.active, reducedMotion, pillScale]);

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pillScale.value }],
  }));

  const iconStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: iconTranslateY.value },
      { scale: iconScale.value },
      { scaleY: iconScaleY.value },
      { rotate: `${iconRotation.value}deg` },
    ],
  }));

  const handlePress = () => {
    runHaloButtonFeedback(reducedMotion, () => {
      switch (props.tab) {
        case "workspace":
          iconScale.set(
            withSequence(
              withTiming(0.88, PRESS_TIMING),
              withTiming(1.05, POP_TIMING),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "threads":
          iconTranslateY.set(
            withSequence(
              withTiming(-2.5, { duration: 85, easing: Easing.out(Easing.cubic) }),
              withSpring(0, SETTLE_SPRING),
            ),
          );
          iconScale.set(
            withSequence(
              withTiming(0.93, { duration: 60, easing: Easing.out(Easing.quad) }),
              withTiming(1.04, { duration: 90, easing: Easing.out(Easing.cubic) }),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "settings":
          gearAngleRef.current += 36;
          iconRotation.set(withSpring(gearAngleRef.current, GEAR_SPRING));
          break;
        case "usage":
          iconScaleY.set(
            withSequence(
              withTiming(0.86, PRESS_TIMING),
              withTiming(1.08, POP_TIMING),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          iconRotation.set(
            withSequence(
              withTiming(-4, PRESS_TIMING),
              withTiming(3, { duration: 90, easing: Easing.out(Easing.cubic) }),
              withSpring(0, SETTLE_SPRING),
            ),
          );
          break;
      }
    });
    props.onPress();
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      accessibilityLabel={props.accessibilityLabel}
      onPress={handlePress}
      className="flex-1 items-center justify-center"
    >
      <Animated.View
        className={cn(
          "h-10 w-16 items-center justify-center rounded-full",
          props.active && "bg-foreground/10",
        )}
        style={pillStyle}
      >
        <View className="relative">
          <Animated.View style={iconStyle}>{props.children}</Animated.View>
          {props.badge ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute -top-0.5 -right-1 size-2 rounded-full bg-primary"
            />
          ) : null}
        </View>
      </Animated.View>
    </Pressable>
  );
}
