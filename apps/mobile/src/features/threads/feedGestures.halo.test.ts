import { describe, expect, it } from "vite-plus/test";

import {
  cancelHaloFeedGesturePull,
  createHaloFeedGestureState,
  HALO_HEADER_MATERIAL_THRESHOLD,
  HALO_KEYBOARD_DISMISS_DRAG_DISTANCE,
  resolveHaloFeedGestureEventKind,
  stepHaloFeedGestureEvent,
  type HaloFeedGestureStepConfig,
} from "./feedGesturesState.halo";
import { PULL_NEW_CHAT_THRESHOLD } from "./pullNewChat.halo";

function sample(y: number, height = 2000, bottom = 120, top = 116) {
  return {
    contentOffset: { x: 0, y },
    contentSize: { width: 390, height },
    layoutMeasurement: { width: 390, height: 800 },
    contentInset: { top, bottom, left: 0, right: 0 },
  };
}

function baseConfig(overrides: Partial<HaloFeedGestureStepConfig> = {}): HaloFeedGestureStepConfig {
  return {
    headerInsetOffset: 0,
    pullEnabled: true,
    reduceMotion: false,
    keyboardVisible: false,
    keyboardMoving: false,
    ...overrides,
  };
}

describe("resolveHaloFeedGestureEventKind", () => {
  it("maps native Reanimated scroll event names to gesture event kinds", () => {
    expect(resolveHaloFeedGestureEventKind("topScroll")).toBeNull();
    expect(resolveHaloFeedGestureEventKind("RCTScrollViewonScroll")).toBe("onScroll");
    expect(resolveHaloFeedGestureEventKind("RCTScrollViewonScrollBeginDrag")).toBe(
      "onScrollBeginDrag",
    );
    expect(resolveHaloFeedGestureEventKind("RCTScrollViewonScrollEndDrag")).toBe("onScrollEndDrag");
    expect(resolveHaloFeedGestureEventKind("RCTScrollViewonMomentumScrollBegin")).toBe(
      "onMomentumScrollBegin",
    );
  });
});

describe("feedGestures transitions", () => {
  it("emits inset-adjusted 6pt header material visibility only on state transitions", () => {
    const state = createHaloFeedGestureState();
    const config = baseConfig({ headerInsetOffset: 116 });

    // At -110 + 116 === 6 (not > 6): remains false, no transition.
    expect(
      stepHaloFeedGestureEvent(state, "onScroll", sample(-110), config).headerVisibleChanged,
    ).toBe(false);

    // Crosses past 6pt (-109 + 116 === 7 > 6): emits true once.
    const shown = stepHaloFeedGestureEvent(state, "onScroll", sample(-109), config);
    expect(shown.headerVisibleChanged).toBe(true);
    expect(shown.nextHeaderVisible).toBe(true);

    // Further scrolling past threshold emits no repeated transition.
    expect(
      stepHaloFeedGestureEvent(state, "onScroll", sample(200), config).headerVisibleChanged,
    ).toBe(false);

    // Returning to <= 6pt emits false once.
    const hidden = stepHaloFeedGestureEvent(
      state,
      "onScroll",
      sample(-116 + HALO_HEADER_MATERIAL_THRESHOLD),
      config,
    );
    expect(hidden.headerVisibleChanged).toBe(true);
    expect(hidden.nextHeaderVisible).toBe(false);
    expect(
      stepHaloFeedGestureEvent(state, "onScroll", sample(-116), config).headerVisibleChanged,
    ).toBe(false);
  });

  it("dismisses the keyboard once per drag after traveling past 16pt", () => {
    const state = createHaloFeedGestureState();
    const openKeyboard = baseConfig({ keyboardVisible: true });

    stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(500), openKeyboard);
    // Exactly 16pt does not trigger (strict > 16).
    expect(
      stepHaloFeedGestureEvent(
        state,
        "onScroll",
        sample(500 - HALO_KEYBOARD_DISMISS_DRAG_DISTANCE),
        openKeyboard,
      ).dismissKeyboard,
    ).toBe(false);

    // Past 16pt triggers once.
    expect(
      stepHaloFeedGestureEvent(
        state,
        "onScroll",
        sample(500 - HALO_KEYBOARD_DISMISS_DRAG_DISTANCE - 1),
        openKeyboard,
      ).dismissKeyboard,
    ).toBe(true);

    // Continuing the same drag never fires a second dismissal.
    expect(
      stepHaloFeedGestureEvent(state, "onScroll", sample(400), openKeyboard).dismissKeyboard,
    ).toBe(false);

    // Ending drag clears origin; a new drag when keyboard is hidden does not dismiss.
    stepHaloFeedGestureEvent(state, "onScrollEndDrag", sample(400), openKeyboard);
    const closedKeyboard = baseConfig({ keyboardVisible: false });
    stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(400), closedKeyboard);
    expect(
      stepHaloFeedGestureEvent(state, "onScroll", sample(300), closedKeyboard).dismissKeyboard,
    ).toBe(false);
  });

  it("preserves bounce baseline, 96pt release threshold, fade-out vs reduced motion, and cancellation", () => {
    const state = createHaloFeedGestureState();
    const config = baseConfig();
    // Resting end = 2000 - 800 + 120 = 1320.
    // Begin while already bounced 100pt past end -> baseline = 100.
    const begin = stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(1420), config);
    expect(begin.overscrollAction).toBe("clear");

    // Dragging to 1440 yields only 20pt beyond baseline.
    const move1 = stepHaloFeedGestureEvent(state, "onScroll", sample(1440), config);
    expect(move1.overscrollAction).toBe("set");
    expect(move1.overscrollValue).toBe(20);

    // Retreating to rest lowers baseline to 0 and clears overscroll.
    const retreat = stepHaloFeedGestureEvent(state, "onScroll", sample(1320), config);
    expect(retreat.overscrollAction).toBe("clear");

    // Pulling past 96pt from rest arms and releases with fade-out.
    const pull = stepHaloFeedGestureEvent(
      state,
      "onScroll",
      sample(1320 + PULL_NEW_CHAT_THRESHOLD),
      config,
    );
    expect(pull.overscrollAction).toBe("set");
    expect(pull.overscrollValue).toBe(PULL_NEW_CHAT_THRESHOLD);

    const release = stepHaloFeedGestureEvent(
      state,
      "onScrollEndDrag",
      sample(1320 + PULL_NEW_CHAT_THRESHOLD),
      config,
    );
    expect(release.openNewChat).toBe(true);
    expect(release.overscrollAction).toBe("fade-out");

    // Reduced motion clears immediately on release instead of fading out.
    const reduced = baseConfig({ reduceMotion: true });
    stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(1320), reduced);
    stepHaloFeedGestureEvent(state, "onScroll", sample(1430), reduced);
    const reducedRelease = stepHaloFeedGestureEvent(
      state,
      "onScrollEndDrag",
      sample(1430),
      reduced,
    );
    expect(reducedRelease.openNewChat).toBe(true);
    expect(reducedRelease.overscrollAction).toBe("clear");

    // Momentum begin or keyboard motion cancels the pull so release does not open.
    stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(1320), config);
    stepHaloFeedGestureEvent(state, "onScroll", sample(1450), config);
    stepHaloFeedGestureEvent(state, "onMomentumScrollBegin", sample(1450), config);
    expect(
      stepHaloFeedGestureEvent(state, "onScrollEndDrag", sample(1450), config).openNewChat,
    ).toBe(false);

    stepHaloFeedGestureEvent(state, "onScrollBeginDrag", sample(1320), config);
    stepHaloFeedGestureEvent(state, "onScroll", sample(1450), config);
    expect(cancelHaloFeedGesturePull(state)).toBe(true);
    expect(
      stepHaloFeedGestureEvent(state, "onScrollEndDrag", sample(1450), config).openNewChat,
    ).toBe(false);
  });
});
