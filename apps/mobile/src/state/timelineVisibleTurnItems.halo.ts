import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2ThreadProjection, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadDetails } from "./threads";

const NO_VISIBLE_TURN_ITEMS = Atom.make<OrchestrationV2ThreadProjection["visibleTurnItems"]>(
  Object.freeze([]),
).pipe(Atom.withLabel("halo-thread-timeline-visible-turn-items:empty"));

/**
 * Halo's feed reads streamed text for its live headlines and thought previews, so its timeline
 * follows every delta rather than upstream's list that holds while text streams.
 */
export function useHaloTimelineVisibleTurnItems(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? NO_VISIBLE_TURN_ITEMS : environmentThreadDetails.visibleTurnItemsAtom(ref),
  );
}
