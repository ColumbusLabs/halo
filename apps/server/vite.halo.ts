// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  "src/serverSettings.test.ts",
  "src/speech/CloudSpeech.test.ts",
  // Halo adds tracker filtering and Linear/Jira discovery wording to MCP issue tools.
  "src/provider/AgentContextBudget.test.ts",
];
