import {
  createElement,
  useEffect,
  useState,
  type ComponentPropsWithRef,
  type ComponentType,
  type ReactNode,
} from "react";
import { Platform, type NativeScrollEvent, type ViewProps } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  runOnJS,
  type ReanimatedEvent,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useEvent,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
} from "react-native-reanimated";

import { haloRevealActivity } from "../../native/revealActivity.halo";
import { type FeedScrollSample, feedGlideShift } from "./feedEndGlideDistance.halo";

// While a reply rolls in, LegendList snaps to its end each time the reply grows a line. On iOS,
// `HaloFeedScrollSmoother` intercepts that jump synchronously in the scroll view's
// `scrollViewDidScroll:` (same CATransaction) and decays a `sublayerTransform` on Fabric's content
// container at 120Hz via CADisplayLink. Older native binaries without that view fall back to the JS glide.

/** Leftover shifts add up but never past this; longer jumps are deliberate and stay. */
const FEED_GLIDE_MAX_SHIFT = 240;
// Exponential decay with a time constant near 95 ms, measured from Claude's iOS feed. Each
// frame's step is capped, so a stall while new rows mount pauses the glide instead of using it up.
const FEED_GLIDE_TIME_CONSTANT_MS = 95;
const FEED_GLIDE_MAX_FRAME_MS = 1000 / 60;
// Covers the brief gap between server chunks and the last line landing after a leaf reports done.
const FEED_GLIDE_GRACE_MS = 800;

interface HaloFeedScrollSmootherNativeProps extends ViewProps {
  readonly enabled: boolean;
  readonly armed: boolean;
  readonly maxShift: number;
  readonly timeConstantMs: number;
}

let resolvedFeedScrollSmootherView:
  | ComponentType<HaloFeedScrollSmootherNativeProps>
  | null
  | undefined;

function resolveFeedScrollSmootherView(): ComponentType<HaloFeedScrollSmootherNativeProps> | null {
  if (resolvedFeedScrollSmootherView !== undefined) return resolvedFeedScrollSmootherView;
  if (Platform.OS !== "ios") {
    resolvedFeedScrollSmootherView = null;
    return null;
  }
  try {
    const expo = require("expo") as typeof import("expo");
    const module = expo.requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly HaloNativeControls_FeedScrollSmoother?: unknown };
    }>("HaloNativeControls");
    if (!module?.ViewPrototypes?.HaloNativeControls_FeedScrollSmoother) {
      resolvedFeedScrollSmootherView = null;
      return null;
    }
    resolvedFeedScrollSmootherView = expo.requireNativeView<HaloFeedScrollSmootherNativeProps>(
      "HaloNativeControls",
      "FeedScrollSmoother",
    );
  } catch {
    resolvedFeedScrollSmootherView = null;
  }
  return resolvedFeedScrollSmootherView;
}

const SMOOTHER_HOST_STYLE = { flex: 1 } as const;

function useRevealGlideArmedState(): boolean {
  const [armed, setArmed] = useState(() => haloRevealActivity.isAnyActive());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors reveal activity, kept outside React, into the native smoother's armed prop
  useEffect(() => {
    let disarm: ReturnType<typeof setTimeout> | null = null;
    const sync = () => {
      if (haloRevealActivity.isAnyActive()) {
        if (disarm !== null) {
          clearTimeout(disarm);
          disarm = null;
        }
        setArmed(true);
      } else if (disarm === null) {
        disarm = setTimeout(() => {
          disarm = null;
          setArmed(false);
        }, FEED_GLIDE_GRACE_MS);
      }
    };
    sync();
    const unsubscribe = haloRevealActivity.subscribe(sync);
    return () => {
      unsubscribe();
      if (disarm !== null) clearTimeout(disarm);
    };
  }, []);
  return armed;
}

/**
 * Wraps `NativeScrollViewMarker` on iOS so the native `FeedScrollSmoother` sits outside
 * `ScrollViewMarker` (preserving its single-direct-child ScrollView invariant) and smoothly
 * compensates programmatic end-following snaps synchronously in UIKit.
 */
export function HaloFeedScrollSmootherHost(props: { readonly children: ReactNode }) {
  const NativeSmoother = resolveFeedScrollSmootherView();
  const reduceMotion = useReducedMotion();
  const armed = useRevealGlideArmedState();
  if (!NativeSmoother) {
    return <>{props.children}</>;
  }
  return createElement(
    NativeSmoother,
    {
      enabled: !reduceMotion,
      armed,
      maxShift: FEED_GLIDE_MAX_SHIFT,
      timeConstantMs: FEED_GLIDE_TIME_CONSTANT_MS,
      style: SMOOTHER_HOST_STYLE,
    },
    props.children,
  );
}

const NATIVE_SCROLL_EVENT_NAMES = [
  "onScroll",
  "onScrollBeginDrag",
  "onScrollEndDrag",
  "onMomentumScrollBegin",
  "onMomentumScrollEnd",
];

/**
 * Fallback arming for older native binaries without `FeedScrollSmoother`.
 */
function useRevealGlideArming(
  armed: SharedValue<boolean>,
  startGlideFrames: (active: boolean) => void,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors reveal activity, kept outside React, into a UI-thread value
  useEffect(() => {
    let disarm: ReturnType<typeof setTimeout> | null = null;
    const sync = () => {
      if (haloRevealActivity.isAnyActive()) {
        if (disarm !== null) clearTimeout(disarm);
        disarm = null;
        armed.set(true);
        startGlideFrames(true);
      } else if (armed.value && disarm === null) {
        disarm = setTimeout(() => {
          disarm = null;
          armed.set(false);
        }, FEED_GLIDE_GRACE_MS);
      }
    };
    sync();
    const unsubscribe = haloRevealActivity.subscribe(sync);
    return () => {
      unsubscribe();
      if (disarm !== null) clearTimeout(disarm);
    };
  }, [armed, startGlideFrames]);
}

// Reanimated's own useScrollOffset listens this way; its handler type is not exported.
interface ScrollEventSubscription {
  readonly workletEventHandler: {
    readonly registerForEvents: (viewTag: number) => void;
    readonly unregisterFromEvents: (viewTag: number) => void;
  };
}

function FallbackGlidingFeedScrollView(props: ComponentPropsWithRef<typeof Animated.ScrollView>) {
  const { ref: forwardedRef, style, ...rest } = props;
  const animatedRef = useAnimatedRef<Animated.ScrollView>();
  const glide = useSharedValue(0);
  const lastSample = useSharedValue<FeedScrollSample | null>(null);
  const userScrolling = useSharedValue(false);
  const armed = useSharedValue(haloRevealActivity.isAnyActive());
  const glideFrames = useFrameCallback((frame) => {
    "worklet";
    if (glide.value === 0) return;
    const step = Math.min(frame.timeSincePreviousFrame ?? 0, FEED_GLIDE_MAX_FRAME_MS);
    const next = glide.value * Math.exp(-step / FEED_GLIDE_TIME_CONSTANT_MS);
    glide.set(Math.abs(next) < 0.25 ? 0 : next);
  }, false);
  const setGlideFramesActive = glideFrames.setActive;
  useRevealGlideArming(armed, setGlideFramesActive);
  const stopGlideFramesIfIdle = () => {
    if (!armed.value && glide.value === 0) setGlideFramesActive(false);
  };
  useAnimatedReaction(
    () => armed.value || glide.value !== 0,
    (gliding, wasGliding) => {
      if (!gliding && wasGliding) runOnJS(stopGlideFramesIfIdle)();
    },
  );
  const reduceMotion = useReducedMotion();
  const { progress: keyboardProgress } = useReanimatedKeyboardAnimation();

  const scrollEvents = useEvent<NativeScrollEvent>((event: ReanimatedEvent<NativeScrollEvent>) => {
    "worklet";
    const name = event.eventName;
    if (name.endsWith("onScrollBeginDrag") || name.endsWith("onMomentumScrollBegin")) {
      userScrolling.set(true);
      if (glide.value !== 0) glide.set(0);
    } else if (name.endsWith("onScrollEndDrag") || name.endsWith("onMomentumScrollEnd")) {
      userScrolling.set(false);
    }
    const next = { offset: event.contentOffset.y, contentHeight: event.contentSize.height };
    const previous = lastSample.value;
    lastSample.set(next);
    const keyboardMoving = keyboardProgress.value > 0 && keyboardProgress.value < 1;
    if (
      !name.endsWith("onScroll") ||
      reduceMotion ||
      !armed.value ||
      userScrolling.value ||
      keyboardMoving
    ) {
      return;
    }
    const shift = feedGlideShift({
      previous,
      next,
      viewportHeight: event.layoutMeasurement.height,
      insetBottom: event.contentInset.bottom,
      maxShift: FEED_GLIDE_MAX_SHIFT,
      gliding: glide.value > 0,
    });
    const current = glide.value;
    if (shift === 0 || (shift < 0 && current <= 0)) return;
    glide.set(
      shift > 0 ? Math.min(current + shift, FEED_GLIDE_MAX_SHIFT) : Math.max(current + shift, 0),
    );
  }, NATIVE_SCROLL_EVENT_NAMES) as unknown as ScrollEventSubscription;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the UI-thread handler to the native scroll view's events
  useEffect(
    () =>
      animatedRef.observe((tag) => {
        if (!tag) return;
        scrollEvents.workletEventHandler.registerForEvents(tag);
        return () => scrollEvents.workletEventHandler.unregisterFromEvents(tag);
      }),
    [animatedRef, scrollEvents],
  );

  const glideStyle = useAnimatedStyle(() => ({ transform: [{ translateY: glide.value }] }));
  const setRef = (node: Animated.ScrollView | null) => {
    animatedRef(node);
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };
  return <Animated.ScrollView {...rest} ref={setRef} style={[style, glideStyle]} />;
}

/**
 * The thread feed's scroll view. When the native `FeedScrollSmoother` host is present on iOS, it
 * renders `<Animated.ScrollView>` directly with zero JS/Reanimated scroll overhead.
 */
export function HaloGlidingFeedScrollView(
  props: ComponentPropsWithRef<typeof Animated.ScrollView>,
) {
  if (resolveFeedScrollSmootherView() !== null) {
    return <Animated.ScrollView {...props} />;
  }
  return <FallbackGlidingFeedScrollView {...props} />;
}
