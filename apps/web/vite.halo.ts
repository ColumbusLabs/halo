// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  // Halo folds only the tool work between replies; see components/chat/haloTurnFolds.halo.ts.
  "src/components/chat/MessagesTimeline.logic.test.ts",
  // Halo titles notifications with the chat; see components/threadNotificationText.halo.ts.
  "src/components/ThreadNotificationCoordinator.badge.browser.test.ts",
];
