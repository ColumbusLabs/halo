import type { NativeScrollEvent } from "react-native";

export const PULL_NEW_CHAT_THRESHOLD = 96;

export type PullNewChatMetrics = Pick<
  NativeScrollEvent,
  "contentOffset" | "contentSize" | "layoutMeasurement" | "contentInset"
>;

/** Overscroll distance past the resting bottom of the feed, safe to call from Reanimated worklets. */
export function pullNewChatBottomDistance(event: PullNewChatMetrics): number {
  "worklet";
  const { contentOffset, contentSize, layoutMeasurement, contentInset } = event;
  // Short conversations rest at the top inset even when the keyboard is visible.
  const end = Math.max(
    -contentInset.top,
    contentSize.height - layoutMeasurement.height + contentInset.bottom,
  );
  const distance = contentOffset.y - end;
  return layoutMeasurement.height > 0 && Number.isFinite(distance) ? Math.max(0, distance) : 0;
}

export function createNewChatPull() {
  let baseline: number | null = null;
  function move(event: PullNewChatMetrics) {
    if (baseline === null) return 0;
    const pull = pullNewChatBottomDistance(event);
    baseline = Math.min(baseline, pull);
    return pull - baseline;
  }
  return {
    begin(event: PullNewChatMetrics) {
      // Catching an existing bounce must not count as a pull.
      baseline ??= pullNewChatBottomDistance(event);
    },
    move,
    release(event: PullNewChatMetrics) {
      const open = move(event) >= PULL_NEW_CHAT_THRESHOLD;
      baseline = null;
      return open;
    },
    cancel() {
      baseline = null;
    },
  };
}
