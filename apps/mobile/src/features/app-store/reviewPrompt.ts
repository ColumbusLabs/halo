import { createReviewPrompt } from "@t3tools/client-runtime/app-store";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as StoreReview from "expo-store-review";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { HALO_HAS_STORE_LISTING } from "./haloStoreListing.halo";

export const reviewPrompt = createReviewPrompt({
  load: () => {
    if (!HALO_HAS_STORE_LISTING) return undefined;
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    return AsyncResult.isSuccess(preferences)
      ? (preferences.value.reviewPrompt ?? null)
      : undefined;
  },
  save: (history) => {
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { reviewPrompt: history });
  },
  requestReview: async () => {
    if (await StoreReview.isAvailableAsync()) await StoreReview.requestReview();
  },
});
