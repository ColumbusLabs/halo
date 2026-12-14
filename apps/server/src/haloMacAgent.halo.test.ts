// oxlint-disable effecttsgo/node-builtin-import -- Writes temporary agent config files with synchronous Node APIs.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  parseStoredHaloMacAgentConfig,
  readHaloMacAgentConfig,
  readHaloMacStatusFromHost,
  runHaloMacAppActionOnHost,
} from "./haloMacAgent.halo.ts";

describe("haloMacAgent server helpers", () => {
  it.effect("reads installed Mac agent config from baseDir on darwin", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "halo-mac-agent-test-"));
      try {
        NodeFS.writeFileSync(
          NodePath.join(dir, "halo-mac-agent.json"),
          JSON.stringify({
            version: 1,
            port: 3779,
            token: "abcdef0123456789abcdef0123456789",
            mountPath: "/_halo-mac",
            tailscaleUrl: "https://mac.tail.ts.net/_halo-mac/",
            label: "Dev Mac",
          }),
        );
        const config = yield* readHaloMacAgentConfig(dir, "darwin");
        expect(config).toEqual({
          supported: true,
          installed: true,
          token: "abcdef0123456789abcdef0123456789",
          baseUrl: "https://mac.tail.ts.net/_halo-mac",
          label: "Dev Mac",
          mountPath: "/_halo-mac",
        });
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("reports unsupported cleanly on non-macOS hosts", () =>
    Effect.gen(function* () {
      const config = yield* readHaloMacAgentConfig("/tmp", "linux");
      expect(config).toEqual({ supported: false, installed: false });

      const status = yield* readHaloMacStatusFromHost(
        Effect.succeed({
          sampledAt: 1_700_000_000_000,
          cpuUtilization: 0.2,
          cpuCount: 4,
          availableMemoryBytes: 1024,
          totalMemoryBytes: 2048,
        }),
        "linux",
      );
      expect(status).toBeNull();

      const action = yield* runHaloMacAppActionOnHost(
        { appId: "chatgpt", action: "open" },
        Effect.succeed({
          sampledAt: 1_700_000_000_000,
          cpuUtilization: 0.2,
          cpuCount: 4,
          availableMemoryBytes: 1024,
          totalMemoryBytes: 2048,
        }),
        "linux",
      );
      expect(action.ok).toBe(false);
    }),
  );

  it("rejects malformed stored config", () => {
    expect(parseStoredHaloMacAgentConfig("{bad")).toBeNull();
    expect(parseStoredHaloMacAgentConfig(JSON.stringify({ token: "short" }))).toBeNull();
  });
});
