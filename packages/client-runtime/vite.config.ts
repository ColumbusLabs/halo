import "vite-plus/test/config";
import { defineConfig } from "vite-plus";
import { haloSkippedUpstreamTests } from "./vite.halo.ts";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "stories/**/*.story.ts", "benchmarks/**/*.test.ts"],
    exclude: haloSkippedUpstreamTests,
    setupFiles: [
      "../shared/src/testing/i18n.ts",
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});
