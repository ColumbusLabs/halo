import { Platform } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { HaloPhoneTabBar } from "../layout/workspace/HaloPhoneTabBar";
import { haloTabBarHeight } from "../layout/workspace/halo-phone-tabs";
import { HALO_PHONE_TABS } from "../layout/workspace/halo-phone-tabs-platform";

/**
 * Reserves the iPhone bottom tab bar height below the chat composer so the composer rests right
 * above the tab strip while closed and still lands flush above the keyboard when it opens.
 */
export function haloChatComposerBottomInset(input: {
  readonly baseInset: number;
  readonly bottomSafeArea: number;
  readonly showPhoneTabBar: boolean;
}): number {
  if (!input.showPhoneTabBar) return input.baseInset;
  return Math.max(input.baseInset, haloTabBarHeight(input.bottomSafeArea));
}

export function useHaloChatComposerBottomInset(isSplitLayout: boolean) {
  const showPhoneTabBar = HALO_PHONE_TABS && !isSplitLayout;
  const baseInset = useComposerBottomInset();
  const insets = useSafeAreaInsets();
  const windowMetrics = useNativeLayoutMetrics();
  const bottomSafeArea =
    Platform.OS === "ios" ? (windowMetrics?.safeArea.bottom ?? insets.bottom) : insets.bottom;
  return {
    showPhoneTabBar,
    composerBottomInset: haloChatComposerBottomInset({
      baseInset,
      bottomSafeArea,
      showPhoneTabBar,
    }),
  };
}

/**
 * Keeps Halo's iPhone bottom tab strip visible below the chat composer and smoothly tucks it away
 * on the UI thread as soon as the keyboard starts rising (or when an overlay like the model rail
 * takes over).
 */
export function HaloChatPhoneTabBar(props: {
  readonly hidden: boolean;
  readonly overlayHidden?: boolean | undefined;
  readonly showBackdrop: boolean;
}) {
  const insets = useSafeAreaInsets();
  const windowMetrics = useNativeLayoutMetrics();
  const bottomSafeArea =
    Platform.OS === "ios" ? (windowMetrics?.safeArea.bottom ?? insets.bottom) : insets.bottom;
  const height = haloTabBarHeight(bottomSafeArea);
  const { progress } = useReanimatedKeyboardAnimation();
  const overlayHidden = props.overlayHidden === true;

  const animatedStyle = useAnimatedStyle(() => {
    if (overlayHidden) {
      return { opacity: 0, transform: [{ translateY: 14 }] };
    }
    const keyboardFade = Math.max(0, 1 - progress.value * 4);
    return {
      opacity: keyboardFade,
      transform: [{ translateY: progress.value * 14 }],
    };
  }, [overlayHidden]);

  const nonInteractive = props.hidden || overlayHidden;
  return (
    <Animated.View
      pointerEvents={nonInteractive ? "none" : "box-none"}
      accessibilityElementsHidden={nonInteractive}
      importantForAccessibility={nonInteractive ? "no-hide-descendants" : "auto"}
      style={[{ position: "absolute", left: 0, right: 0, bottom: 0, height }, animatedStyle]}
    >
      <HaloPhoneTabBar
        showBackdrop={props.showBackdrop}
        surface="screen"
        selectedOverride="threads"
      />
    </Animated.View>
  );
}
