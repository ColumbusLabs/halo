// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  "src/app/DesktopAppIdentity.test.ts",
  "src/app/DesktopClerk.test.ts",
  "src/app/DesktopPreReadyPlatform.test.ts",
];

// The same, for single cases of a file whose other cases still hold in Halo. A setup file skips
// them, because `vp run check:changed` replaces any configured name pattern with its own `-t`.
export const haloSkippedUpstreamCases = [
  // Halo turns desktop pop-outs on by default (DesktopClientSettings.halo.test.ts).
  "keeps every other setting when one value in the file is unreadable",
];
