const DELAY_MS = 70;
const SLOP_PX = 6;

interface TouchPoint {
  readonly pageX: number;
  readonly pageY: number;
}

/**
 * Loads a chat once a press is held still, so a touch that becomes a scroll loads nothing.
 * Feed it raw touches: Pressability delays `onPressOut` too long to cancel with.
 */
export function createPressPreload() {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let origin: TouchPoint = { pageX: 0, pageY: 0 };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    start(touch: TouchPoint, preload: () => void) {
      cancel();
      origin = { pageX: touch.pageX, pageY: touch.pageY };
      timer = setTimeout(() => {
        timer = null;
        preload();
      }, DELAY_MS);
    },
    move(touch: TouchPoint) {
      if (
        Math.abs(touch.pageX - origin.pageX) > SLOP_PX ||
        Math.abs(touch.pageY - origin.pageY) > SLOP_PX
      ) {
        cancel();
      }
    },
    cancel,
  };
}

/** One touch presses one row at a time, so the rows share it. */
export const threadPressPreload = createPressPreload();
