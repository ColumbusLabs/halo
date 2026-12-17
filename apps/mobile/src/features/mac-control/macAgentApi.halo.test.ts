import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  deriveTailscaleMacAgentUrl,
  fetchMacAgentStatus,
  formatUptime,
  normalizeMacAgentBaseUrl,
  parseHaloMacServices,
  parseMacAgentPairingInput,
} from "./macAgentApi.halo";

describe("macAgentApi.halo", () => {
  it("normalizes hostnames and URLs onto /_halo-mac", () => {
    expect(normalizeMacAgentBaseUrl("workstation.tail1234.ts.net")).toBe(
      "https://workstation.tail1234.ts.net/_halo-mac",
    );
    expect(normalizeMacAgentBaseUrl("https://mac.tail.ts.net/")).toBe(
      "https://mac.tail.ts.net/_halo-mac",
    );
    expect(normalizeMacAgentBaseUrl("https://mac.tail.ts.net/_halo-mac/")).toBe(
      "https://mac.tail.ts.net/_halo-mac",
    );
    expect(normalizeMacAgentBaseUrl("http://127.0.0.1:3779")).toBe(
      "http://127.0.0.1:3779/_halo-mac",
    );
    expect(normalizeMacAgentBaseUrl("http://mac.tail.ts.net/_halo-mac")).toBeNull();
    expect(normalizeMacAgentBaseUrl("ftp://mac.tail.ts.net")).toBeNull();
    expect(normalizeMacAgentBaseUrl("https://user:pass@mac.tail.ts.net")).toBeNull();
  });

  it("derives Tailscale Mac agent URL from saved environment routes", () => {
    expect(
      deriveTailscaleMacAgentUrl([
        "http://192.168.1.10:3773",
        "https://workstation.tail1234.ts.net",
      ]),
    ).toBe("https://workstation.tail1234.ts.net/_halo-mac");
    expect(deriveTailscaleMacAgentUrl(["http://192.168.1.10:3773"])).toBeNull();
  });

  it("parses both JSON pairing payloads and manual URL + token pairs", () => {
    const token = "0123456789abcdef0123456789abcdef";
    expect(
      parseMacAgentPairingInput(
        JSON.stringify({
          baseUrl: "https://mac.tail.ts.net/_halo-mac/",
          token,
          label: "Dev Mac",
        }),
      ),
    ).toEqual({
      baseUrl: "https://mac.tail.ts.net/_halo-mac",
      token,
      label: "Dev Mac",
    });

    expect(parseMacAgentPairingInput("mac.tail.ts.net", token)).toEqual({
      baseUrl: "https://mac.tail.ts.net/_halo-mac",
      token,
    });
    expect(parseMacAgentPairingInput("mac.tail.ts.net", "too-short")).toBeNull();
  });

  it("formats uptime concisely", () => {
    expect(formatUptime(45)).toBe("1m");
    expect(formatUptime(3_900)).toBe("1h 5m");
    expect(formatUptime(90_000)).toBe("1d 1h");
  });

  it("validates HaloMacServices payloads strictly and omits invalid ones", () => {
    const validWatcher = {
      installed: true,
      running: true,
      pid: 1234,
      lastExitCode: -15,
      lastSynchronizedAt: 1_700_000_000_000,
      lastLogLine: "Notification watcher synchronized",
      lastLogAt: 1_700_000_000_000,
      bundleCommit: "d6f0d70fe5d7",
    };

    expect(parseHaloMacServices({ agentVersion: 3, pushWatcher: validWatcher })).toEqual({
      agentVersion: 3,
      pushWatcher: validWatcher,
    });

    const minimalWatcher = {
      installed: false,
      running: false,
      pid: null,
      lastExitCode: null,
      lastSynchronizedAt: null,
      lastLogLine: null,
      lastLogAt: null,
      bundleCommit: null,
    };
    const withoutVersion = parseHaloMacServices({ pushWatcher: minimalWatcher });
    expect(withoutVersion).toEqual({ pushWatcher: minimalWatcher });
    expect(withoutVersion).not.toHaveProperty("agentVersion");

    expect(parseHaloMacServices(null)).toBeUndefined();
    expect(parseHaloMacServices(undefined)).toBeUndefined();
    expect(parseHaloMacServices([])).toBeUndefined();
    expect(parseHaloMacServices({})).toBeUndefined();
    expect(parseHaloMacServices({ agentVersion: -1, pushWatcher: validWatcher })).toBeUndefined();
    expect(parseHaloMacServices({ agentVersion: 2.5, pushWatcher: validWatcher })).toBeUndefined();
    expect(parseHaloMacServices({ agentVersion: "3", pushWatcher: validWatcher })).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, installed: "yes" } }),
    ).toBeUndefined();
    expect(parseHaloMacServices({ pushWatcher: { ...validWatcher, pid: -1 } })).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, lastExitCode: 1.5 } }),
    ).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, lastSynchronizedAt: -5 } }),
    ).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, lastLogLine: 123 } }),
    ).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, lastLogAt: "now" } }),
    ).toBeUndefined();
    expect(
      parseHaloMacServices({ pushWatcher: { ...validWatcher, bundleCommit: false } }),
    ).toBeUndefined();
  });

  describe("fetchMacAgentStatus services normalization", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const baseStatus = {
      hostname: "Dev Mac",
      sampledAt: 1_700_000_000_000,
      uptimeSeconds: 3600,
      cpuUtilization: 0.25,
      cpuCount: 8,
      totalMemoryBytes: 16 * 1024 ** 3,
      availableMemoryBytes: 8 * 1024 ** 3,
      usedMemoryBytes: 8 * 1024 ** 3,
      memoryPressure: "normal",
      diskFreeBytes: 100 * 1024 ** 3,
      diskTotalBytes: 500 * 1024 ** 3,
      apps: [{ id: "halo", name: "Halo", installed: true, running: true }],
    };

    it("keeps valid services and strips malformed services", async () => {
      const services = {
        agentVersion: 3,
        pushWatcher: {
          installed: true,
          running: true,
          pid: 42,
          lastExitCode: null,
          lastSynchronizedAt: 1_700_000_000_000,
          lastLogLine: "Notification watcher synchronized",
          lastLogAt: 1_700_000_000_000,
          bundleCommit: "abcdef123456",
        },
      };

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(
          new Response(JSON.stringify({ ...baseStatus, services }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
      const okStatus = await fetchMacAgentStatus({
        baseUrl: "http://127.0.0.1:3779/_halo-mac",
        token: "0123456789abcdef0123456789abcdef",
      });
      expect(okStatus.services).toEqual(services);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(
          new Response(JSON.stringify({ ...baseStatus, services: { pushWatcher: "bad" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
      const strippedStatus = await fetchMacAgentStatus({
        baseUrl: "http://127.0.0.1:3779/_halo-mac",
        token: "0123456789abcdef0123456789abcdef",
      });
      expect(strippedStatus).not.toHaveProperty("services");
    });
  });
});
