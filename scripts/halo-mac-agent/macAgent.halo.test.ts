// oxlint-disable effecttsgo/global-fetch -- Drives the real agent server over HTTP.
import type * as NodeNet from "node:net";
import {
  HALO_MAC_AGENT_VERSION as CONTRACT_HALO_MAC_AGENT_VERSION,
  HALO_MAC_APPS as CONTRACT_HALO_MAC_APPS,
} from "@t3tools/contracts/haloMacAgent.halo";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  HALO_MAC_APPS,
  inspectMacApps,
  isHaloMacAppAction,
  isHaloMacAppId,
  parseLsappinfoPidsMap,
  parseRunningAppPidsMap,
} from "./apps.halo.ts";
import { buildLaunchAgentPlist, extractPlistNodePath, resolveStableNodePath } from "./cli.halo.ts";
import { HALO_MAC_AGENT_VERSION, parseMacAgentConfig, verifyBearerToken } from "./config.halo.ts";
import {
  computeCpuUtilization,
  createMacMetricsSampler,
  parseDarwinMemoryPressure,
  parseDarwinVmStatAvailableBytes,
  type HaloMacStatus,
} from "./metrics.halo.ts";
import { createMacAgentServer, normalizeAgentPathname } from "./server.halo.ts";

describe("halo-mac-agent config & auth", () => {
  it("validates stored config and normalizes URLs", () => {
    const parsed = parseMacAgentConfig(
      JSON.stringify({
        version: 1,
        port: 3779,
        token: "0123456789abcdef0123456789abcdef",
        mountPath: "/_halo-mac/",
        tailscaleUrl: "https://mac.tail.ts.net/_halo-mac/",
        label: "Dev Mac",
      }),
    );
    expect(parsed).toEqual({
      version: 1,
      port: 3779,
      token: "0123456789abcdef0123456789abcdef",
      mountPath: "/_halo-mac",
      tailscaleUrl: "https://mac.tail.ts.net/_halo-mac",
      label: "Dev Mac",
    });
    expect(parseMacAgentConfig(JSON.stringify({ port: 80, token: "short" }))).toBeNull();
  });

  it("keeps a valid positive integer agentVersion and drops invalid values", () => {
    const base = {
      version: 1,
      port: 3779,
      token: "0123456789abcdef0123456789abcdef",
      mountPath: "/_halo-mac",
    };

    expect(parseMacAgentConfig(JSON.stringify({ ...base, agentVersion: 2 }))).toEqual({
      ...base,
      agentVersion: 2,
    });

    for (const invalid of [0, -1, 1.5, "2", null, true]) {
      const parsed = parseMacAgentConfig(JSON.stringify({ ...base, agentVersion: invalid }));
      expect(parsed).toEqual(base);
      expect(parsed).not.toHaveProperty("agentVersion");
    }
  });

  it("verifies bearer tokens with constant-time equality", () => {
    const token = "super-secret-token-value-123456";
    expect(verifyBearerToken(`Bearer ${token}`, token)).toBe(true);
    expect(verifyBearerToken(`bearer ${token}`, token)).toBe(true);
    expect(verifyBearerToken(`Bearer ${token}x`, token)).toBe(false);
    expect(verifyBearerToken("Basic abc", token)).toBe(false);
    expect(verifyBearerToken(undefined, token)).toBe(false);
  });
});

describe("halo-mac-agent apps & metrics", () => {
  it("keeps the standalone app allowlist and helper version identical to packages/contracts", () => {
    expect(HALO_MAC_APPS).toEqual(CONTRACT_HALO_MAC_APPS);
    expect(HALO_MAC_AGENT_VERSION).toBe(CONTRACT_HALO_MAC_AGENT_VERSION);
  });

  it("parses NSRunningApplication PID maps and inspects app state", async () => {
    const parsed = parseRunningAppPidsMap(
      JSON.stringify({
        "com.openai.codex": [74042],
        "com.google.antigravity": [],
        "com.anthropic.claudefordesktop": [],
        "com.columbuslabs.halo.desktop": [86747],
      }),
    );
    expect(parsed?.get("com.openai.codex")).toEqual([74042]);
    expect(parsed?.get("com.columbuslabs.halo.desktop")).toEqual([86747]);
    expect(parseRunningAppPidsMap("{bad")).toBeNull();

    const apps = await inspectMacApps({
      existsSync: (path) =>
        path === "/Applications/ChatGPT.app" || path === "/Applications/Halo.app",
      queryRunningPids: async () => parsed!,
    });
    expect(apps).toEqual([
      { id: "chatgpt", name: "ChatGPT", installed: true, running: true },
      { id: "antigravity", name: "Antigravity", installed: false, running: false },
      { id: "claude", name: "Claude", installed: false, running: false },
      { id: "halo", name: "Halo", installed: true, running: true },
    ]);
  });

  it("parses lsappinfo output for multiple bundle IDs, multiple PIDs, and NULL entries", () => {
    const sample = [
      "[ NULL ]  ASN:0x0-0x30030: ",
      '    bundleID="com.apple.loginwindow"',
      '    pid = 1641 !cgsConnection !signalled type="UIElement"',
      "",
      "[ NULL ]  ASN:0x0-0x39039: ",
      "    bundleID=[ NULL ] ",
      '    pid = 1687 !cgsConnection !signalled type="BackgroundOnly"',
      "",
      "[ NULL ]  ASN:0x0-0xcd0cd: ",
      '    bundleID="com.openai.codex"',
      '    pid = 2800 !cgsConnection !signalled type="Foreground"',
      "",
      "[ NULL ]  ASN:0x0-0x1c01c0: ",
      '    bundleID="com.columbuslabs.halo.desktop"',
      '    pid = 59939 !cgsConnection !signalled type="Foreground"',
      "",
      "[ NULL ]  ASN:0x0-0x1c01c1: ",
      '    bundleID="com.columbuslabs.halo.desktop"',
      '    pid = 60001 !cgsConnection !signalled type="Foreground"',
    ].join("\n");

    const parsed = parseLsappinfoPidsMap(sample, [
      "com.openai.codex",
      "com.google.antigravity",
      "com.columbuslabs.halo.desktop",
    ]);
    expect(parsed?.get("com.openai.codex")).toEqual([2800]);
    expect(parsed?.get("com.google.antigravity")).toEqual([]);
    expect(parsed?.get("com.columbuslabs.halo.desktop")).toEqual([59939, 60001]);
    expect(parseLsappinfoPidsMap("", ["com.openai.codex"])).toBeNull();
  });

  it("coalesces concurrent in-flight status samples in createMacMetricsSampler", async () => {
    let serviceCalls = 0;
    const gate = Promise.withResolvers<void>();
    const sampler = createMacMetricsSampler({
      services: async () => {
        serviceCalls += 1;
        await gate.promise;
        return {
          agentVersion: HALO_MAC_AGENT_VERSION,
          pushWatcher: {
            installed: true,
            running: true,
            pid: 123,
            lastExitCode: 0,
            lastSynchronizedAt: null,
            lastLogLine: null,
            lastLogAt: null,
            bundleCommit: null,
          },
        };
      },
    });
    const firstPromise = sampler("Mac A");
    const secondPromise = sampler("Mac B");
    expect(serviceCalls).toBe(1);
    const postAction = sampler("Mac A", true);
    const afterActionPoll = sampler("Mac B");
    gate.resolve();
    await Promise.all([postAction, afterActionPoll]);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(serviceCalls).toBe(2);
    expect(first.hostname).toBe("Mac A");
    expect(second.hostname).toBe("Mac B");
    expect(first.sampledAt).toBe(second.sampledAt);
  });

  it("clears in-flight coalesced state cleanly on rejection without unhandled rejections", async () => {
    // An expired initial CPU sample forces the fallback sampling window.
    using initialTime = vi.spyOn(Date, "now").mockReturnValueOnce(0);
    let attempts = 0;
    const sampler = createMacMetricsSampler({
      services: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient services error");
        }
        return {
          agentVersion: HALO_MAC_AGENT_VERSION,
          pushWatcher: {
            installed: true,
            running: true,
            pid: 456,
            lastExitCode: 0,
            lastSynchronizedAt: null,
            lastLogLine: null,
            lastLogAt: null,
            bundleCommit: null,
          },
        };
      },
    });
    initialTime.mockRestore();
    await expect(sampler("Mac A")).rejects.toThrow("transient services error");
    const recovered = await sampler("Mac A");
    expect(attempts).toBe(2);
    expect(recovered.services?.pushWatcher.pid).toBe(456);
  });

  it("validates strict app allowlist and actions", () => {
    expect(isHaloMacAppId("chatgpt")).toBe(true);
    expect(isHaloMacAppId("antigravity")).toBe(true);
    expect(isHaloMacAppId("claude")).toBe(true);
    expect(isHaloMacAppId("halo")).toBe(true);
    expect(isHaloMacAppId("terminal")).toBe(false);
    expect(isHaloMacAppAction("open")).toBe(true);
    expect(isHaloMacAppAction("force-close")).toBe(true);
    expect(isHaloMacAppAction("rm")).toBe(false);
  });

  it("parses vm_stat available memory, pressure levels, and CPU utilization", () => {
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                   1000.",
      "Pages active:                                 5000.",
      "Pages inactive:                               2000.",
      "Pages speculative:                             500.",
    ].join("\n");
    expect(parseDarwinVmStatAvailableBytes(vmStat)).toBe(3500 * 16384);
    expect(parseDarwinMemoryPressure("1\n")).toBe("normal");
    expect(parseDarwinMemoryPressure("2\n")).toBe("warning");
    expect(parseDarwinMemoryPressure("4\n")).toBe("critical");
    expect(parseDarwinMemoryPressure("bad")).toBe("unknown");

    expect(
      computeCpuUtilization(
        { idle: 100, total: 200, count: 8, atMs: 1_000 },
        { idle: 125, total: 300, count: 8, atMs: 3_000 },
      ),
    ).toBeCloseTo(0.75, 5);
  });

  it("prefers stable Homebrew/system Node symlinks and builds a valid Aqua LaunchAgent plist", () => {
    expect(
      resolveStableNodePath({
        existsSync: (p) => p === "/opt/homebrew/bin/node",
        execPath: "/opt/homebrew/Cellar/node/26.12.1/bin/node",
      }),
    ).toBe("/opt/homebrew/bin/node");
    expect(
      resolveStableNodePath({
        existsSync: () => false,
        execPath: "/custom/node",
      }),
    ).toBe("/custom/node");

    const plist = buildLaunchAgentPlist({
      label: "com.columbuslabs.halo.mac-agent",
      nodePath: "/opt/homebrew/bin/node",
      entryPath: "/Users/alice/.t3/halo-mac-agent/cli.halo.ts",
      logPath: "/Users/alice/Library/Logs/halo-mac-agent.log",
      configPath: "/Users/alice/.t3/halo-mac-agent.json",
    });
    expect(plist).toContain("<key>LimitLoadToSessionType</key>");
    expect(plist).toContain("<string>Aqua</string>");
    expect(extractPlistNodePath(plist)).toBe("/opt/homebrew/bin/node");
  });
});

describe("halo-mac-agent HTTP server", () => {
  const servers: Array<ReturnType<typeof createMacAgentServer>> = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
  });

  it("handles both direct and mount-prefixed routes and enforces bearer auth", async () => {
    expect(normalizeAgentPathname("/_halo-mac/v1/status")).toBe("/v1/status");
    expect(normalizeAgentPathname("/v1/status")).toBe("/v1/status");

    const token = "test-mac-agent-token-0123456789";
    const mockStatus: HaloMacStatus = {
      hostname: "Dev MacBook Air",
      sampledAt: 1_700_000_000_000,
      uptimeSeconds: 3600,
      cpuUtilization: 0.42,
      cpuCount: 8,
      totalMemoryBytes: 24 * 1024 ** 3,
      availableMemoryBytes: 10 * 1024 ** 3,
      usedMemoryBytes: 14 * 1024 ** 3,
      memoryPressure: "normal",
      diskFreeBytes: 120 * 1024 ** 3,
      diskTotalBytes: 500 * 1024 ** 3,
      apps: [{ id: "chatgpt", name: "ChatGPT", installed: true, running: false }],
    };
    const calls: Array<{ appId: string; action: string }> = [];

    const sampleStatus = vi.fn(async () => mockStatus);
    const server = createMacAgentServer({
      token,
      sampleStatus,
      executeAppAction: async (appId, action) => {
        calls.push({ appId, action });
        return { ok: true, appId, action, running: action === "open" };
      },
    });
    servers.push(server);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const health = await fetch(`${base}/_halo-mac/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      service: "halo-mac-agent",
      version: HALO_MAC_AGENT_VERSION,
    });

    const unauthorized = await fetch(`${base}/_halo-mac/v1/status`);
    expect(unauthorized.status).toBe(401);

    const statusRes = await fetch(`${base}/_halo-mac/v1/status`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual(mockStatus);

    const invalidAction = await fetch(`${base}/v1/apps/action`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ appId: "finder", action: "open" }),
    });
    expect(invalidAction.status).toBe(400);

    const openAction = await fetch(`${base}/_halo-mac/v1/apps/action`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ appId: "chatgpt", action: "force-close" }),
    });
    expect(openAction.status).toBe(200);
    expect(sampleStatus).toHaveBeenLastCalledWith(true);
    expect(calls).toEqual([{ appId: "chatgpt", action: "force-close" }]);
  });
});
