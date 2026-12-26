import { useLayoutEffect, useReducer, useSyncExternalStore } from "react";

import { haloRevealActivity, type RevealActivityStore } from "./haloRevealActivity.halo";

// Compositor-only exponential feed glide (τ = 95ms, maxShift = 240px) matching mobile's
// FeedScrollSmoother. Cancels on user scroll gestures or prefers-reduced-motion.

const FEED_GLIDE_MAX_SHIFT = 240;
const FEED_GLIDE_TIME_CONSTANT_MS = 95;
const FEED_GLIDE_MAX_FRAME_MS = 1000 / 60;
const FEED_GLIDE_GRACE_MS = 800;
const START_END_TOLERANCE_PX = 4;
const USER_GESTURE_SUPPRESS_MS = 180;

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export interface FeedScrollSample {
  readonly offset: number;
  readonly contentHeight: number;
}

function computeFeedGlideShift(input: {
  readonly previous: FeedScrollSample | null;
  readonly next: FeedScrollSample;
  readonly viewportHeight: number;
  readonly maxShift: number;
  readonly gliding: boolean;
}): number {
  if (!input.previous) return 0;
  const moved = input.next.offset - input.previous.offset;
  if (moved === 0 || Math.abs(moved) > input.maxShift) return 0;
  const end = input.next.contentHeight - input.viewportHeight;
  const previousEnd = input.previous.contentHeight - input.viewportHeight;
  const nearEnd = input.gliding
    ? input.next.offset >= end - input.maxShift
    : input.next.offset >= end - START_END_TOLERANCE_PX ||
      input.previous.offset >= previousEnd - START_END_TOLERANCE_PX;
  return nearEnd ? moved : 0;
}

interface FeedGlideArmedStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => boolean;
}

const glideArmedStores = new WeakMap<RevealActivityStore, FeedGlideArmedStore>();

function getGlideArmedStore(activity: RevealActivityStore): FeedGlideArmedStore {
  const existing = glideArmedStores.get(activity);
  if (existing) return existing;

  let armedState = false;
  let disarmTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  let unsubscribeActivity: (() => void) | null = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const sync = () => {
    if (activity.isAnyActive()) {
      if (disarmTimer !== null) {
        clearTimeout(disarmTimer);
        disarmTimer = null;
      }
      if (!armedState) {
        armedState = true;
        notify();
      }
    } else if (armedState && disarmTimer === null) {
      disarmTimer = setTimeout(() => {
        disarmTimer = null;
        if (!activity.isAnyActive() && armedState) {
          armedState = false;
          notify();
        }
      }, FEED_GLIDE_GRACE_MS);
    }
  };

  const store: FeedGlideArmedStore = {
    subscribe: (listener) => {
      if (listeners.size === 0) {
        armedState = activity.isAnyActive();
        unsubscribeActivity = activity.subscribe(sync);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unsubscribeActivity?.();
          unsubscribeActivity = null;
          if (disarmTimer !== null) {
            clearTimeout(disarmTimer);
            disarmTimer = null;
          }
          armedState = false;
        }
      };
    },
    getSnapshot: () => armedState || activity.isAnyActive(),
  };

  glideArmedStores.set(activity, store);
  return store;
}

const subscribeNoop = () => () => {};
const getFalseSnapshot = () => false;

/** True while any streaming reveal in this feed is active (plus an 800ms grace window) and motion is allowed. */
export function useHaloFeedGlideArmed(
  enabled: boolean,
  activity: RevealActivityStore = haloRevealActivity,
): boolean {
  const store = getGlideArmedStore(activity);
  const read = enabled ? store.getSnapshot : getFalseSnapshot;
  const armed = useSyncExternalStore(
    enabled ? store.subscribe : subscribeNoop,
    read,
    getFalseSnapshot,
  );
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- catches reveal registrations made earlier in the same commit
  useLayoutEffect(() => {
    const current = enabled ? store.getSnapshot() : false;
    if (current !== armed) rerender();
  }, [armed, enabled, store]);
  return armed;
}

/**
 * Attaches compositor-only exponential decay glide to a timeline scroll container.
 * Returns a cleanup callback that restores styles and removes all listeners.
 */
export function attachHaloFeedGlide(
  scrollNode: HTMLElement,
  activity: RevealActivityStore = haloRevealActivity,
): () => void {
  const win = scrollNode.ownerDocument.defaultView ?? window;
  const reducedMotionQuery =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  let armed = activity.isAnyActive();
  let reducedMotion = reducedMotionQuery?.matches ?? false;
  let userGestureActive = false;
  const activePointers = new Set<number>();
  let activeTouchCount = 0;
  let pointerListenersAttached = false;
  let touchListenersAttached = false;
  let blurListenerAttached = false;
  let glide = 0;
  let lastSample: FeedScrollSample | null = null;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let disarmTimer: ReturnType<typeof setTimeout> | null = null;
  let userInteractTimer: ReturnType<typeof setTimeout> | null = null;
  let transformedTarget: HTMLElement | null = null;

  const isUserInteracting = () =>
    userGestureActive || activePointers.size > 0 || activeTouchCount > 0;

  const sampleNow = (): FeedScrollSample => ({
    offset: scrollNode.scrollTop,
    contentHeight: scrollNode.scrollHeight,
  });

  const getContentTarget = (): HTMLElement | null => {
    const child = scrollNode.firstElementChild;
    return child instanceof HTMLElement ? child : null;
  };

  const applyTransform = (px: number) => {
    const target = getContentTarget();
    if (transformedTarget && transformedTarget !== target) {
      transformedTarget.style.transform = "";
      transformedTarget = null;
    }
    if (!target) return;
    if (px === 0) {
      target.style.transform = "";
      transformedTarget = null;
    } else {
      target.style.transform = `translate3d(0, ${px.toFixed(2)}px, 0)`;
      transformedTarget = target;
    }
  };

  const stopLoop = () => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const resetGlide = () => {
    stopLoop();
    if (glide !== 0 || transformedTarget !== null) {
      glide = 0;
      applyTransform(0);
    }
  };

  const syncBlurListener = () => {
    const needed = pointerListenersAttached || touchListenersAttached;
    if (needed && !blurListenerAttached) {
      blurListenerAttached = true;
      win.addEventListener("blur", onWindowBlur);
    } else if (!needed && blurListenerAttached) {
      blurListenerAttached = false;
      win.removeEventListener("blur", onWindowBlur);
    }
  };

  const attachPointerWindowListeners = () => {
    if (pointerListenersAttached) return;
    pointerListenersAttached = true;
    win.addEventListener("pointerup", onPointerRelease, { capture: true, passive: true });
    win.addEventListener("pointercancel", onPointerRelease, { capture: true, passive: true });
    win.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    win.addEventListener("mouseup", onMouseUp, { capture: true, passive: true });
    syncBlurListener();
  };

  const detachPointerWindowListeners = () => {
    if (!pointerListenersAttached) return;
    pointerListenersAttached = false;
    win.removeEventListener("pointerup", onPointerRelease, true);
    win.removeEventListener("pointercancel", onPointerRelease, true);
    win.removeEventListener("pointermove", onPointerMove, true);
    win.removeEventListener("mouseup", onMouseUp, true);
    syncBlurListener();
  };

  const attachTouchWindowListeners = () => {
    if (touchListenersAttached) return;
    touchListenersAttached = true;
    win.addEventListener("touchend", onTouchRelease, { capture: true, passive: true });
    win.addEventListener("touchcancel", onTouchRelease, { capture: true, passive: true });
    syncBlurListener();
  };

  const detachTouchWindowListeners = () => {
    if (!touchListenersAttached) return;
    touchListenersAttached = false;
    win.removeEventListener("touchend", onTouchRelease, true);
    win.removeEventListener("touchcancel", onTouchRelease, true);
    syncBlurListener();
  };

  const tick = (now: number) => {
    rafId = null;
    if (reducedMotion || isUserInteracting() || glide === 0) {
      resetGlide();
      return;
    }
    const step = Math.min(Math.max(now - lastFrameMs, 0), FEED_GLIDE_MAX_FRAME_MS);
    lastFrameMs = now;
    const next = glide * Math.exp(-step / FEED_GLIDE_TIME_CONSTANT_MS);
    if (Math.abs(next) < 0.25) {
      resetGlide();
      return;
    }
    glide = next;
    applyTransform(glide);
    rafId = win.requestAnimationFrame(tick);
  };

  const ensureLoop = () => {
    if (rafId !== null || glide === 0) return;
    lastFrameMs = win.performance.now();
    rafId = win.requestAnimationFrame(tick);
  };

  const markUserGesture = () => {
    userGestureActive = true;
    resetGlide();
    if (userInteractTimer !== null) clearTimeout(userInteractTimer);
    userInteractTimer = setTimeout(() => {
      userInteractTimer = null;
      userGestureActive = false;
      if (armed && !reducedMotion && !isUserInteracting()) {
        // Re-baseline once interaction settles so the next live growth glides smoothly
        // without having read scrollHeight on every scroll tick during the gesture.
        lastSample = sampleNow();
      } else {
        lastSample = null;
      }
    }, USER_GESTURE_SUPPRESS_MS);
  };

  const onPointerDown = (event: PointerEvent) => {
    activePointers.add(event.pointerId);
    attachPointerWindowListeners();
    resetGlide();
  };

  const onPointerRelease = (event: PointerEvent) => {
    if (activePointers.delete(event.pointerId) && activePointers.size === 0) {
      detachPointerWindowListeners();
      markUserGesture();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    // Native scrollbar drags can release without firing pointerup on the window.
    if (event.pointerType === "mouse" && event.buttons === 0 && activePointers.size > 0) {
      activePointers.clear();
      detachPointerWindowListeners();
      markUserGesture();
    }
  };

  const onMouseUp = () => {
    if (activePointers.size > 0) {
      activePointers.clear();
      detachPointerWindowListeners();
      markUserGesture();
    }
  };

  const onTouchStart = (event: Event) => {
    const touches = "touches" in event ? (event as TouchEvent).touches?.length : undefined;
    activeTouchCount = touches !== undefined && touches > 0 ? touches : activeTouchCount + 1;
    attachTouchWindowListeners();
    resetGlide();
  };

  const onTouchMove = () => {
    resetGlide();
  };

  const onTouchRelease = (event: Event) => {
    if (activeTouchCount === 0) return;
    const touches = "touches" in event ? (event as TouchEvent).touches?.length : undefined;
    activeTouchCount = touches !== undefined ? touches : Math.max(0, activeTouchCount - 1);
    if (activeTouchCount === 0) {
      detachTouchWindowListeners();
      markUserGesture();
    }
  };

  const onWindowBlur = () => {
    const hadDrag = activePointers.size > 0 || activeTouchCount > 0;
    activePointers.clear();
    activeTouchCount = 0;
    detachPointerWindowListeners();
    detachTouchWindowListeners();
    if (hadDrag) markUserGesture();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key)) markUserGesture();
  };

  const onScroll = () => {
    // Skip layout-forcing scrollHeight reads whenever glide cannot run (normal scrolling,
    // reduced motion, or active user wheel/drag gestures).
    if (!armed || reducedMotion || isUserInteracting()) return;
    const next = sampleNow();
    const previous = lastSample;
    lastSample = next;

    const shift = computeFeedGlideShift({
      previous,
      next,
      viewportHeight: scrollNode.clientHeight,
      maxShift: FEED_GLIDE_MAX_SHIFT,
      gliding: glide > 0,
    });
    if (shift === 0 || (shift < 0 && glide <= 0)) return;
    glide = shift > 0 ? Math.min(glide + shift, FEED_GLIDE_MAX_SHIFT) : Math.max(glide + shift, 0);
    applyTransform(glide);
    if (glide > 0) ensureLoop();
    else resetGlide();
  };

  const syncArmed = () => {
    if (activity.isAnyActive()) {
      if (disarmTimer !== null) {
        clearTimeout(disarmTimer);
        disarmTimer = null;
      }
      if (!armed) {
        armed = true;
        if (!reducedMotion && !isUserInteracting()) {
          // Capture baseline scroll position once on arming so the first live growth glides.
          lastSample = sampleNow();
        }
      }
    } else if (armed && disarmTimer === null) {
      disarmTimer = setTimeout(() => {
        disarmTimer = null;
        armed = false;
        lastSample = null;
      }, FEED_GLIDE_GRACE_MS);
    }
  };

  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    if (reducedMotion) {
      resetGlide();
      lastSample = null;
    } else if (armed && !isUserInteracting()) {
      lastSample = sampleNow();
    }
  };

  const unsubscribeActivity = activity.subscribe(syncArmed);
  reducedMotionQuery?.addEventListener("change", onReducedMotionChange);
  scrollNode.addEventListener("scroll", onScroll, { passive: true });
  scrollNode.addEventListener("wheel", markUserGesture, { passive: true });
  scrollNode.addEventListener("pointerdown", onPointerDown, { passive: true });
  scrollNode.addEventListener("touchstart", onTouchStart, { passive: true });
  scrollNode.addEventListener("touchmove", onTouchMove, { passive: true });
  scrollNode.addEventListener("keydown", onKeyDown, { passive: true });

  return () => {
    unsubscribeActivity();
    reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
    scrollNode.removeEventListener("scroll", onScroll);
    scrollNode.removeEventListener("wheel", markUserGesture);
    scrollNode.removeEventListener("pointerdown", onPointerDown);
    scrollNode.removeEventListener("touchstart", onTouchStart);
    scrollNode.removeEventListener("touchmove", onTouchMove);
    scrollNode.removeEventListener("keydown", onKeyDown);
    activePointers.clear();
    activeTouchCount = 0;
    detachPointerWindowListeners();
    detachTouchWindowListeners();
    if (disarmTimer !== null) clearTimeout(disarmTimer);
    if (userInteractTimer !== null) clearTimeout(userInteractTimer);
    resetGlide();
  };
}
