import type { NativeScrollEvent } from "react-native";

export const PULL_NEW_CHAT_THRESHOLD = 96;

type Metrics = Pick<
  NativeScrollEvent,
  "contentOffset" | "contentSize" | "layoutMeasurement" | "contentInset"
>;

function bottomPull(event: Metrics) {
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
  function move(event: Metrics) {
    if (baseline === null) return 0;
    const pull = bottomPull(event);
    baseline = Math.min(baseline, pull);
    return pull - baseline;
  }
  return {
    begin(event: Metrics) {
      // Catching an existing bounce must not count as a pull.
      baseline ??= bottomPull(event);
    },
    move,
    release(event: Metrics) {
      const open = move(event) >= PULL_NEW_CHAT_THRESHOLD;
      baseline = null;
      return open;
    },
    cancel() {
      baseline = null;
    },
  };
}
