import { useSyncExternalStore } from "react";

import { haloRevealActivity } from "./haloRevealActivity.halo";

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

let glideArmedState = false;
let glideDisarmTimer: ReturnType<typeof setTimeout> | null = null;
const glideArmedListeners = new Set<() => void>();
let glideActivityUnsubscribe: (() => void) | null = null;

function notifyGlideArmedListeners() {
  for (const listener of glideArmedListeners) listener();
}

function syncGlideArmedState() {
  if (haloRevealActivity.isAnyActive()) {
    if (glideDisarmTimer !== null) {
      clearTimeout(glideDisarmTimer);
      glideDisarmTimer = null;
    }
    if (!glideArmedState) {
      glideArmedState = true;
      notifyGlideArmedListeners();
    }
  } else if (glideArmedState && glideDisarmTimer === null) {
    glideDisarmTimer = setTimeout(() => {
      glideDisarmTimer = null;
      if (!haloRevealActivity.isAnyActive() && glideArmedState) {
        glideArmedState = false;
        notifyGlideArmedListeners();
      }
    }, FEED_GLIDE_GRACE_MS);
  }
}

function subscribeGlideArmed(listener: () => void): () => void {
  if (glideArmedListeners.size === 0) {
    glideArmedState = haloRevealActivity.isAnyActive();
    glideActivityUnsubscribe = haloRevealActivity.subscribe(syncGlideArmedState);
  }
  glideArmedListeners.add(listener);
  return () => {
    glideArmedListeners.delete(listener);
    if (glideArmedListeners.size === 0) {
      glideActivityUnsubscribe?.();
      glideActivityUnsubscribe = null;
      if (glideDisarmTimer !== null) {
        clearTimeout(glideDisarmTimer);
        glideDisarmTimer = null;
      }
      glideArmedState = false;
    }
  };
}

function getGlideArmedSnapshot(): boolean {
  return glideArmedState || haloRevealActivity.isAnyActive();
}

const subscribeNoop = () => () => {};
const getFalseSnapshot = () => false;

/** True while any streaming reveal is active (plus an 800ms grace window) and motion is allowed. */
export function useHaloFeedGlideArmed(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? subscribeGlideArmed : subscribeNoop,
    enabled ? getGlideArmedSnapshot : getFalseSnapshot,
    getFalseSnapshot,
  );
}

/**
 * Attaches compositor-only exponential decay glide to a timeline scroll container.
 * Returns a cleanup callback that restores styles and removes all listeners.
 */
export function attachHaloFeedGlide(scrollNode: HTMLElement): () => void {
  const win = scrollNode.ownerDocument.defaultView ?? window;
  const reducedMotionQuery =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  let armed = haloRevealActivity.isAnyActive();
  let reducedMotion = reducedMotionQuery?.matches ?? false;
  let userInteracting = false;
  let glide = 0;
  let lastSample: FeedScrollSample | null = null;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let disarmTimer: ReturnType<typeof setTimeout> | null = null;
  let userInteractTimer: ReturnType<typeof setTimeout> | null = null;
  let transformedTarget: HTMLElement | null = null;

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

  const tick = (now: number) => {
    rafId = null;
    if (reducedMotion || userInteracting || glide === 0) {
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
    lastFrameMs = performance.now();
    rafId = win.requestAnimationFrame(tick);
  };

  const markUserGesture = () => {
    userInteracting = true;
    resetGlide();
    if (userInteractTimer !== null) clearTimeout(userInteractTimer);
    userInteractTimer = setTimeout(() => {
      userInteractTimer = null;
      userInteracting = false;
    }, USER_GESTURE_SUPPRESS_MS);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key)) markUserGesture();
  };

  const onScroll = () => {
    const next: FeedScrollSample = {
      offset: scrollNode.scrollTop,
      contentHeight: scrollNode.scrollHeight,
    };
    const previous = lastSample;
    lastSample = next;
    if (!armed || reducedMotion || userInteracting) return;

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
    if (haloRevealActivity.isAnyActive()) {
      if (disarmTimer !== null) {
        clearTimeout(disarmTimer);
        disarmTimer = null;
      }
      armed = true;
    } else if (armed && disarmTimer === null) {
      disarmTimer = setTimeout(() => {
        disarmTimer = null;
        armed = false;
      }, FEED_GLIDE_GRACE_MS);
    }
  };

  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    if (reducedMotion) resetGlide();
  };

  const unsubscribeActivity = haloRevealActivity.subscribe(syncArmed);
  reducedMotionQuery?.addEventListener("change", onReducedMotionChange);
  scrollNode.addEventListener("scroll", onScroll, { passive: true });
  scrollNode.addEventListener("wheel", markUserGesture, { passive: true });
  scrollNode.addEventListener("pointerdown", markUserGesture, { passive: true });
  scrollNode.addEventListener("touchstart", markUserGesture, { passive: true });
  scrollNode.addEventListener("keydown", onKeyDown, { passive: true });

  return () => {
    unsubscribeActivity();
    reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
    scrollNode.removeEventListener("scroll", onScroll);
    scrollNode.removeEventListener("wheel", markUserGesture);
    scrollNode.removeEventListener("pointerdown", markUserGesture);
    scrollNode.removeEventListener("touchstart", markUserGesture);
    scrollNode.removeEventListener("keydown", onKeyDown);
    if (disarmTimer !== null) clearTimeout(disarmTimer);
    if (userInteractTimer !== null) clearTimeout(userInteractTimer);
    resetGlide();
  };
}
