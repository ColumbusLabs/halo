// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  // Halo never requests deferred turns; ThreadSync.halo.story.ts keeps its other cases.
  "stories/ThreadSync.story.ts",
  "src/state/threadSubagents.test.ts",
];
