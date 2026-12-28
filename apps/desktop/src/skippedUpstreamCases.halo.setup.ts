import { beforeEach } from "vite-plus/test";

import { haloSkippedUpstreamCases } from "../vite.halo.ts";

beforeEach(({ skip, task }) => {
  skip(haloSkippedUpstreamCases.includes(task.name), "Halo changes this on purpose");
});
