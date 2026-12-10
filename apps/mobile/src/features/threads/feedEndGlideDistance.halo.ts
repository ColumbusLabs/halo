export interface FeedScrollSample {
  readonly offset: number;
  readonly contentHeight: number;
}

const START_END_TOLERANCE_PT = 4;

/**
 * How far an end-following scroll just jumped, in points.
 *
 * Starting a new glide requires being anchored at the end (tight 4pt tolerance) so MVCP reflow
 * adjustments above the end do not trigger false glides. Once gliding (`gliding: true`), the end
 * band widens to `maxShift` so rapid multi-line bursts keep gliding seamlessly.
 */
export function feedGlideShift(input: {
  readonly previous: FeedScrollSample | null;
  readonly next: FeedScrollSample;
  readonly viewportHeight: number;
  readonly insetBottom: number;
  readonly maxShift: number;
  readonly gliding?: boolean;
}): number {
  "worklet";
  if (!input.previous) return 0;
  const moved = input.next.offset - input.previous.offset;
  if (moved === 0 || Math.abs(moved) > input.maxShift) return 0;
  const end = input.next.contentHeight + input.insetBottom - input.viewportHeight;
  const previousEnd = input.previous.contentHeight + input.insetBottom - input.viewportHeight;
  const nearEnd = input.gliding
    ? input.next.offset >= end - input.maxShift
    : input.next.offset >= end - START_END_TOLERANCE_PT ||
      input.previous.offset >= previousEnd - START_END_TOLERANCE_PT;
  return nearEnd ? moved : 0;
}
