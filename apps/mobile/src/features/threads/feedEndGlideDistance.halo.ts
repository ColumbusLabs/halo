const FEED_GLIDE_AT_END_TOLERANCE = 4;

export interface FeedScrollSample {
  readonly offset: number;
  readonly contentHeight: number;
}

/**
 * How far the list moved the feed on its own at its end, signed, or 0. Snaps toward the end as a
 * reply grows count, and so do the snaps back while a just-sent message holds the top and the
 * space below it shrinks line by line. Jumps longer than `maxShift` are deliberate and stay.
 */
export function feedGlideShift(input: {
  readonly previous: FeedScrollSample | null;
  readonly next: FeedScrollSample;
  readonly viewportHeight: number;
  readonly insetBottom: number;
  readonly maxShift: number;
}): number {
  "worklet";
  const { previous, next } = input;
  if (previous === null) return 0;
  const moved = next.offset - previous.offset;
  if (moved === 0 || Math.abs(moved) > input.maxShift) return 0;
  const end = next.contentHeight + input.insetBottom - input.viewportHeight;
  if (next.offset < end - FEED_GLIDE_AT_END_TOLERANCE) return 0;
  return moved;
}
