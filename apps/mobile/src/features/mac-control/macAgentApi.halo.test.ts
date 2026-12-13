import { describe, expect, it } from "vite-plus/test";

import {
  deriveTailscaleMacAgentUrl,
  formatUptime,
  normalizeMacAgentBaseUrl,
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
});
