import * as Haptics from "expo-haptics";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  type ComponentPropsWithRef,
} from "react";
import { AppState, Platform, type NativeScrollEvent } from "react-native";
import {
  KeyboardController,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, {
  runOnJS,
  type ReanimatedEvent,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useEvent,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { HaloGlidingFeedScrollView } from "./feedEndGlide.halo";
import {
  HALO_PULL_NEW_CHAT_RELEASE_FADE_MS,
  resolveHaloFeedGestureEventKind,
  stepHaloFeedGestureEvent,
  type HaloFeedGestureState,
} from "./feedGesturesState.halo";

const NATIVE_GESTURE_SCROLL_EVENT_NAMES = [
  "onScroll",
  "onScrollBeginDrag",
  "onScrollEndDrag",
  "onMomentumScrollBegin",
];

// Reanimated's own useScrollOffset listens this way; its handler type is not exported.
interface ScrollEventSubscription {
  readonly workletEventHandler: {
    readonly registerForEvents: (viewTag: number) => void;
    readonly unregisterFromEvents: (viewTag: number) => void;
  };
}

export interface HaloFeedGesturesController {
  readonly attachScrollView: (tag: number) => () => void;
}

const HaloFeedGesturesContext = createContext<HaloFeedGesturesController | null>(null);

export const HaloFeedGesturesProvider = HaloFeedGesturesContext.Provider;

/**
 * Wraps `HaloGlidingFeedScrollView` so the UI-thread gesture handler subscribes to its native
 * view tag via the same `animatedRef.observe` pattern as `feedEndGlide.halo.tsx`.
 */
export function HaloFeedGesturesScrollView(
  props: ComponentPropsWithRef<typeof Animated.ScrollView>,
) {
  const { ref: forwardedRef, ...rest } = props;
  const animatedRef = useAnimatedRef<Animated.ScrollView>();
  const controller = useContext(HaloFeedGesturesContext);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the UI-thread gesture handler to the native scroll view's events
  useEffect(() => {
    if (!controller) return;
    return animatedRef.observe((tag) => {
      if (!tag) return;
      return controller.attachScrollView(tag);
    });
  }, [animatedRef, controller]);

  const setRef = (node: Animated.ScrollView | null) => {
    animatedRef(node);
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };

  return <HaloGlidingFeedScrollView {...rest} ref={setRef} />;
}

export function useHaloFeedGestures(options: {
  readonly threadKey: string;
  readonly focused: boolean;
  readonly ready: boolean;
  readonly hasConversation: boolean;
  readonly reduceMotion: boolean;
  readonly headerInsetOffset: number;
  readonly onHeaderMaterialVisibilityChange: (visible: boolean) => void;
}): {
  readonly overscroll: SharedValue<number>;
  readonly controller: HaloFeedGesturesController | null;
} {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const isIOS = Platform.OS === "ios";
  const pullEnabled = isIOS && options.focused && options.ready && options.hasConversation;
  const activeThread = pullEnabled ? options.threadKey : null;

  const { height: keyboardHeight, progress: keyboardProgress } = useReanimatedKeyboardAnimation();
  const overscroll = useSharedValue(0);
  const headerVisibleSV = useSharedValue(false);
  const keyboardDismissOriginSV = useSharedValue<number | null>(null);
  const pullBaselineSV = useSharedValue<number | null>(null);
  const pullActiveSV = useSharedValue(false);
  const activeThreadSV = useSharedValue(activeThread);
  const reduceMotionSV = useSharedValue(options.reduceMotion);
  const headerInsetOffsetSV = useSharedValue(options.headerInsetOffset);

  const emitHeaderVisibility = useEffectEvent((visible: boolean) => {
    options.onHeaderMaterialVisibilityChange(visible);
  });

  const emitDismissKeyboard = useCallback(() => {
    void KeyboardController.dismiss();
  }, []);

  const emitOpenNewChat = useEffectEvent((thread: string) => {
    if (thread !== activeThread || AppState.currentState !== "active") return;
    if (startNewTask() === "draft") {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs gesture configuration props into UI-thread shared values
  useEffect(() => {
    activeThreadSV.set(activeThread);
  }, [activeThread, activeThreadSV]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs reduceMotion into UI-thread shared value
  useEffect(() => {
    reduceMotionSV.set(options.reduceMotion);
  }, [options.reduceMotion, reduceMotionSV]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs inset offset into UI-thread shared value
  useEffect(() => {
    headerInsetOffsetSV.set(options.headerInsetOffset);
  }, [options.headerInsetOffset, headerInsetOffsetSV]);

  const cancelPull = useCallback(() => {
    pullBaselineSV.set(null);
    pullActiveSV.set(false);
    keyboardDismissOriginSV.set(null);
    overscroll.set(0);
  }, [keyboardDismissOriginSV, overscroll, pullActiveSV, pullBaselineSV]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interrupt native drags on background, blur and route replacement
  useEffect(() => {
    if (activeThread === null) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancelPull();
    });
    return () => {
      subscription.remove();
      cancelPull();
    };
  }, [activeThread, cancelPull]);

  useAnimatedReaction(
    () => activeThreadSV.value !== null && keyboardProgress.value > 0 && keyboardProgress.value < 1,
    (moving, previous) => {
      if (moving && !previous) {
        pullBaselineSV.set(null);
        pullActiveSV.set(false);
        overscroll.set(0);
      }
    },
  );

  const scrollEvents = useEvent<NativeScrollEvent>((event: ReanimatedEvent<NativeScrollEvent>) => {
    "worklet";
    const kind = resolveHaloFeedGestureEventKind(event.eventName);
    if (kind === null) return;

    const progress = keyboardProgress.value;
    const keyboardMoving = progress > 0 && progress < 1;
    const keyboardVisible = progress > 0 || keyboardHeight.value < 0;

    const state: HaloFeedGestureState = {
      headerVisible: headerVisibleSV.value,
      keyboardDismissOrigin: keyboardDismissOriginSV.value,
      pullBaseline: pullBaselineSV.value,
      pullActive: pullActiveSV.value,
    };
    const transition = stepHaloFeedGestureEvent(state, kind, event, {
      headerInsetOffset: headerInsetOffsetSV.value,
      pullEnabled: activeThreadSV.value !== null,
      reduceMotion: reduceMotionSV.value,
      keyboardVisible,
      keyboardMoving,
    });
    if (state.headerVisible !== headerVisibleSV.value) headerVisibleSV.set(state.headerVisible);
    if (state.keyboardDismissOrigin !== keyboardDismissOriginSV.value) {
      keyboardDismissOriginSV.set(state.keyboardDismissOrigin);
    }
    if (state.pullBaseline !== pullBaselineSV.value) pullBaselineSV.set(state.pullBaseline);
    if (state.pullActive !== pullActiveSV.value) pullActiveSV.set(state.pullActive);

    if (transition.overscrollAction === "set") {
      overscroll.set(transition.overscrollValue);
    } else if (transition.overscrollAction === "clear") {
      overscroll.set(0);
    } else if (transition.overscrollAction === "fade-out") {
      overscroll.set(withTiming(0, { duration: HALO_PULL_NEW_CHAT_RELEASE_FADE_MS }));
    }

    if (transition.headerVisibleChanged) {
      runOnJS(emitHeaderVisibility)(transition.nextHeaderVisible);
    }
    if (transition.dismissKeyboard) {
      runOnJS(emitDismissKeyboard)();
    }
    if (transition.openNewChat && activeThreadSV.value !== null) {
      runOnJS(emitOpenNewChat)(activeThreadSV.value);
    }
  }, NATIVE_GESTURE_SCROLL_EVENT_NAMES) as unknown as ScrollEventSubscription;

  const controller = useMemo<HaloFeedGesturesController | null>(() => {
    if (!isIOS) return null;
    return {
      attachScrollView(tag: number) {
        scrollEvents.workletEventHandler.registerForEvents(tag);
        return () => {
          scrollEvents.workletEventHandler.unregisterFromEvents(tag);
        };
      },
    };
  }, [isIOS, scrollEvents]);

  return { overscroll, controller };
}
