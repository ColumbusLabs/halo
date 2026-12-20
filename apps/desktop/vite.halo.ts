// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  "src/app/DesktopAppIdentity.test.ts",
  "src/app/DesktopClerk.test.ts",
  "src/app/DesktopPreReadyPlatform.test.ts",
];
