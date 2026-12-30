import { haloSkippedUpstreamTests } from "../vite.halo.ts";
import packageConfig from "../vite.package.config.ts";

// These tests stay uncached: package.json owns the `test` script instead of the shared task.
const { run: _cachedTestTask, ...config } = packageConfig;

export default {
  ...config,
  test: {
    ...config.test,
    exclude: [
      ...config.test!.exclude!,
      ...haloSkippedUpstreamTests.map((file) => file.replace("scripts/", "")),
    ],
  },
};
