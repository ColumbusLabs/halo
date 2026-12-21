/** Width reserved beside the main floating capsule so side-by-side pills stay inside the viewport. */
export function resolveFloatingControlReservedWidth(input: {
  readonly baseInset: number;
  readonly rowGap: number;
  readonly scrollButtonWidth: number;
  readonly showScrollToEnd: boolean;
  readonly hasCapsule: boolean;
  readonly hasCompanionPill: boolean;
  readonly companionPillWidth: number;
}): number {
  const scrollSlot = input.showScrollToEnd ? input.scrollButtonWidth + input.rowGap : 0;
  const companionSlot = input.hasCompanionPill
    ? input.companionPillWidth + (input.hasCapsule ? input.rowGap : 0)
    : 0;
  return input.baseInset + scrollSlot + companionSlot;
}
