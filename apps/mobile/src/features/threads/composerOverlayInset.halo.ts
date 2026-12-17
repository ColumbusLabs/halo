/**
 * The feed's end inset for the composer overlay. The editor row's animated height leads its
 * measured layout by a frame; until the composer reports that height (0), there is no lead.
 */
export function haloComposerOverlayInset(input: {
  readonly overlayHeight: number;
  readonly rowHeight: number | null;
  readonly animatedRowHeight: number;
}): number {
  "worklet";
  if (input.rowHeight === null || input.animatedRowHeight <= 0) return input.overlayHeight;
  return input.overlayHeight + input.animatedRowHeight - input.rowHeight;
}
