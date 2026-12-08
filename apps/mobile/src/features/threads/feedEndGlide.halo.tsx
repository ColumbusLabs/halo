import { useEffect, type ComponentPropsWithRef } from "react";
import type { NativeScrollEvent } from "react-native";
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

// While a reply rolls in, the list snaps to its end each time the reply grows a line. The feed
// shifts back by each snap and lets the shift run out on the UI thread, so the reply glides up
// the way it does in Claude instead of stepping a line at a time. Scroll position and end
// following stay the list's own.

/** Leftover shifts add up but never past this; longer jumps are deliberate and stay. */
const FEED_GLIDE_MAX_SHIFT = 240;
// Exponential decay with a time constant near 100 ms, measured from Claude's iOS feed. Each
// frame's step is capped, so a stall while new rows mount pauses the glide instead of using it up.
const FEED_GLIDE_TIME_CONSTANT_MS = 100;
const FEED_GLIDE_MAX_FRAME_MS = 1000 / 60;
// The last lines of a reveal land a few frames after its leaf reports done.
const FEED_GLIDE_GRACE_MS = 600;

const NATIVE_SCROLL_EVENT_NAMES = [
  "onScroll",
  "onScrollBeginDrag",
  "onScrollEndDrag",
  "onMomentumScrollBegin",
  "onMomentumScrollEnd",
];

/**
 * Arms the glide while a reply reveals, and briefly after, so its last lines glide too. Arming
 * starts the glide's frame callback, which stops once disarmed and settled.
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

/** The thread feed's scroll view, gliding the reply up while it reveals. */
export function HaloGlidingFeedScrollView(
  props: ComponentPropsWithRef<typeof Animated.ScrollView>,
) {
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
  // Checked again on the JS thread: a reveal may have re-armed the glide since this was queued.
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
    });
    // A move back toward the start only cancels a glide still running, as when a sent message
    // holds the top; on its own it would drag the feed past where the list put it.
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
