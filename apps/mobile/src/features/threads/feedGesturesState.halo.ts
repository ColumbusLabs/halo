import {
  PULL_NEW_CHAT_THRESHOLD,
  pullNewChatBottomDistance,
  type PullNewChatMetrics,
} from "./pullNewChat.halo";

export const HALO_HEADER_MATERIAL_THRESHOLD = 6;
export const HALO_KEYBOARD_DISMISS_DRAG_DISTANCE = 16;
export const HALO_PULL_NEW_CHAT_RELEASE_FADE_MS = 150;

export type HaloFeedGestureEventKind =
  | "onScroll"
  | "onScrollBeginDrag"
  | "onScrollEndDrag"
  | "onMomentumScrollBegin";

export interface HaloFeedGestureState {
  headerVisible: boolean;
  keyboardDismissOrigin: number | null;
  pullBaseline: number | null;
  pullActive: boolean;
}

export interface HaloFeedGestureStepConfig {
  readonly headerInsetOffset: number;
  readonly pullEnabled: boolean;
  readonly reduceMotion: boolean;
  readonly keyboardVisible: boolean;
  readonly keyboardMoving: boolean;
}

export type HaloFeedOverscrollAction = "none" | "set" | "clear" | "fade-out";

export interface HaloFeedGestureStepResult {
  readonly headerVisibleChanged: boolean;
  readonly nextHeaderVisible: boolean;
  readonly dismissKeyboard: boolean;
  readonly overscrollAction: HaloFeedOverscrollAction;
  readonly overscrollValue: number;
  readonly openNewChat: boolean;
}

export function createHaloFeedGestureState(): HaloFeedGestureState {
  "worklet";
  return {
    headerVisible: false,
    keyboardDismissOrigin: null,
    pullBaseline: null,
    pullActive: false,
  };
}

export function cancelHaloFeedGesturePull(state: HaloFeedGestureState): boolean {
  "worklet";
  const hadPull = state.pullBaseline !== null || state.pullActive;
  state.pullBaseline = null;
  state.pullActive = false;
  return hadPull;
}

export function resolveHaloFeedGestureEventKind(
  eventName: string,
): HaloFeedGestureEventKind | null {
  "worklet";
  if (eventName.endsWith("onScroll")) return "onScroll";
  if (eventName.endsWith("onScrollBeginDrag")) return "onScrollBeginDrag";
  if (eventName.endsWith("onScrollEndDrag")) return "onScrollEndDrag";
  if (eventName.endsWith("onMomentumScrollBegin")) return "onMomentumScrollBegin";
  return null;
}

/**
 * Pure worklet transition reducer for iOS feed scroll gestures:
 * - inset-adjusted 6pt header material visibility transitions
 * - single keyboard dismissal after dragging > 16pt
 * - pull-up new chat overscroll, bounce baseline, and 96pt release trigger
 */
export function stepHaloFeedGestureEvent(
  state: HaloFeedGestureState,
  kind: HaloFeedGestureEventKind,
  event: PullNewChatMetrics,
  config: HaloFeedGestureStepConfig,
): HaloFeedGestureStepResult {
  "worklet";
  let headerVisibleChanged = false;
  let nextHeaderVisible = state.headerVisible;
  let dismissKeyboard = false;
  let overscrollAction: HaloFeedOverscrollAction = "none";
  let overscrollValue = 0;
  let openNewChat = false;

  if (kind === "onScrollBeginDrag") {
    state.keyboardDismissOrigin = config.keyboardVisible ? event.contentOffset.y : null;
    if (config.pullEnabled && !config.keyboardMoving) {
      overscrollAction = "clear";
      if (state.pullBaseline === null) {
        // Catching an existing bounce must not count as a pull.
        state.pullBaseline = pullNewChatBottomDistance(event);
      }
    }
  } else if (kind === "onScroll") {
    const visible =
      event.contentOffset.y + config.headerInsetOffset > HALO_HEADER_MATERIAL_THRESHOLD;
    if (visible !== state.headerVisible) {
      state.headerVisible = visible;
      headerVisibleChanged = true;
      nextHeaderVisible = visible;
    }

    if (
      state.keyboardDismissOrigin !== null &&
      state.keyboardDismissOrigin - event.contentOffset.y > HALO_KEYBOARD_DISMISS_DRAG_DISTANCE
    ) {
      state.keyboardDismissOrigin = null;
      dismissKeyboard = true;
    }

    if (config.pullEnabled && state.pullBaseline !== null) {
      const pull = pullNewChatBottomDistance(event);
      const nextBaseline = Math.min(state.pullBaseline, pull);
      state.pullBaseline = nextBaseline;
      const distance = pull - nextBaseline;
      if (distance > 0) {
        state.pullActive = true;
        overscrollAction = "set";
        overscrollValue = distance;
      } else if (state.pullActive) {
        state.pullActive = false;
        overscrollAction = "clear";
      }
    }
  } else if (kind === "onScrollEndDrag") {
    state.keyboardDismissOrigin = null;
    if (config.pullEnabled && state.pullBaseline !== null) {
      const pull = pullNewChatBottomDistance(event);
      const nextBaseline = Math.min(state.pullBaseline, pull);
      state.pullBaseline = nextBaseline;
      const distance = pull - nextBaseline;
      openNewChat = distance >= PULL_NEW_CHAT_THRESHOLD && !config.keyboardMoving;
      state.pullBaseline = null;
      if (state.pullActive) {
        state.pullActive = false;
        overscrollAction = config.reduceMotion ? "clear" : "fade-out";
      }
    } else {
      state.pullBaseline = null;
    }
  } else if (kind === "onMomentumScrollBegin") {
    state.pullBaseline = null;
  }

  return {
    headerVisibleChanged,
    nextHeaderVisible,
    dismissKeyboard,
    overscrollAction,
    overscrollValue,
    openNewChat,
  };
}
