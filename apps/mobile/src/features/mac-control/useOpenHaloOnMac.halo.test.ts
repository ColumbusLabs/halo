import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { macCredentialKey } from "@t3tools/client-runtime/halo-mac-control";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HaloMacStatus } from "@t3tools/contracts/haloMacAgent.halo";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { MacAgentCredentialsState, SavedMacAgentCredentials } from "./macAgentStorage.halo";
import {
  haloClosedOnMac,
  resolveOpenHaloOnMacCredentials,
  scheduleHaloReconnect,
  shouldOfferOpenHaloOnMac,
  watchHaloClosedOnMac,
} from "./openHaloOnMacLogic.halo";

const MAC_ENV_ID = EnvironmentId.make("env-mac");
const STUDIO_ENV_ID = EnvironmentId.make("env-studio");
const OTHER_ENV_ID = EnvironmentId.make("env-other");

function readyState(
  entries: readonly SavedMacAgentCredentials[] | SavedMacAgentCredentials | null,
): MacAgentCredentialsState {
  const list = entries === null ? [] : Array.isArray(entries) ? entries : [entries];
  return {
    status: "ready",
    entries: list,
    selectedKey: list[0] ? macCredentialKey(list[0]) : null,
    dismissedTokenHashes: [],
  };
}

const AUTO_CREDENTIALS: SavedMacAgentCredentials = {
  baseUrl: "https://workstation.tail1234.ts.net/_halo-mac",
  token: "0123456789abcdef0123456789abcdef",
  environmentId: MAC_ENV_ID,
  source: "auto",
};

const STUDIO_CREDENTIALS: SavedMacAgentCredentials = {
  baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
  token: "fedcba9876543210fedcba9876543210",
  environmentId: STUDIO_ENV_ID,
  source: "auto",
};

const MANUAL_CREDENTIALS: SavedMacAgentCredentials = {
  baseUrl: "https://workstation.tail1234.ts.net/_halo-mac",
  token: "0123456789abcdef0123456789abcdef",
  source: "manual",
};

function macStatus(haloRunning: boolean | null): HaloMacStatus {
  return {
    hostname: "workstation",
    sampledAt: 1_700_000_000_000,
    uptimeSeconds: 3_600,
    cpuUtilization: null,
    cpuCount: 8,
    totalMemoryBytes: 16,
    availableMemoryBytes: 8,
    usedMemoryBytes: 8,
    memoryPressure: "normal",
    diskFreeBytes: null,
    diskTotalBytes: null,
    apps: [
      { id: "claude", name: "Claude", installed: true, running: false },
      ...(haloRunning === null
        ? []
        : [{ id: "halo" as const, name: "Halo", installed: true, running: haloRunning }]),
    ],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("shouldOfferOpenHaloOnMac", () => {
  const phaseCases: ReadonlyArray<readonly [EnvironmentConnectionPhase, boolean]> = [
    ["error", true],
    ["available", true],
    ["reconnecting", true],
    ["connected", false],
    ["connecting", false],
    ["offline", false],
    ["unsupported", false],
  ];

  it.each(phaseCases)("for phase %s returns %s when credentials match", (phase, expected) => {
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(AUTO_CREDENTIALS),
        environmentId: MAC_ENV_ID,
        phase,
      }),
    ).toBe(expected);
  });

  it("hides the button when credentials are bound to a different environment", () => {
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(AUTO_CREDENTIALS),
        environmentId: OTHER_ENV_ID,
        phase: "error",
      }),
    ).toBe(false);
  });

  it("resolves per environment when multiple Macs are paired and never targets the wrong Mac", () => {
    const multiState = readyState([AUTO_CREDENTIALS, STUDIO_CREDENTIALS]);
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: multiState,
        environmentId: MAC_ENV_ID,
        phase: "error",
        knownEnvironmentCount: 2,
      })?.baseUrl,
    ).toBe(AUTO_CREDENTIALS.baseUrl);
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: multiState,
        environmentId: STUDIO_ENV_ID,
        phase: "available",
        knownEnvironmentCount: 2,
      })?.baseUrl,
    ).toBe(STUDIO_CREDENTIALS.baseUrl);
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: multiState,
        environmentId: OTHER_ENV_ID,
        phase: "error",
        knownEnvironmentCount: 3,
      }),
    ).toBeNull();
  });

  it("matches an unbound manual Mac by Tailscale route URL and blocks ambiguous unbound targets", () => {
    const mixedState = readyState([MANUAL_CREDENTIALS, STUDIO_CREDENTIALS]);

    // Matching Tailscale route URL uniquely resolves the unbound manual Mac.
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: mixedState,
        environmentId: MAC_ENV_ID,
        phase: "error",
        environmentUrls: ["https://workstation.tail1234.ts.net"],
        knownEnvironmentCount: 2,
      }),
    ).toEqual(MANUAL_CREDENTIALS);

    // Unrelated environment with no matching Tailscale URL must not target the unbound manual Mac.
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: mixedState,
        environmentId: OTHER_ENV_ID,
        phase: "error",
        environmentUrls: ["http://192.168.1.99:3773"],
        knownEnvironmentCount: 3,
      }),
    ).toBeNull();

    // Single unbound manual Mac with multiple known environments and no matching Tailscale URL
    // is ambiguous and must be blocked.
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(MANUAL_CREDENTIALS),
        environmentId: STUDIO_ENV_ID,
        phase: "error",
        environmentUrls: ["https://studio.tail1234.ts.net"],
        knownEnvironmentCount: 2,
      }),
    ).toBe(false);
  });

  it("offers the button for a sole manual pairing with no environmentId bound when unambiguous", () => {
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(MANUAL_CREDENTIALS),
        environmentId: OTHER_ENV_ID,
        phase: "error",
      }),
    ).toBe(true);
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(MANUAL_CREDENTIALS),
        environmentId: null,
        phase: "available",
      }),
    ).toBe(true);
  });

  it("hides the button when credentials are empty or still loading", () => {
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: readyState(null),
        environmentId: MAC_ENV_ID,
        phase: "error",
      }),
    ).toBe(false);
    expect(
      shouldOfferOpenHaloOnMac({
        credentialsState: { status: "loading" },
        environmentId: MAC_ENV_ID,
        phase: "error",
      }),
    ).toBe(false);
  });
});

describe("haloClosedOnMac", () => {
  it.each([
    ["running", true, false],
    ["not running", false, true],
    ["missing from the status", null, false],
  ] as const)("when Halo is %s", (_label, running, expected) => {
    expect(haloClosedOnMac(macStatus(running))).toBe(expected);
  });
});

describe("watchHaloClosedOnMac", () => {
  function setup() {
    vi.useFakeTimers();
    return {
      readStatus: vi.fn<(signal: AbortSignal) => Promise<HaloMacStatus>>(),
      onClosed: vi.fn<() => void>(),
    };
  }

  it("rechecks while Halo is running and stops once it is confirmed closed", async () => {
    const { readStatus, onClosed } = setup();
    readStatus.mockResolvedValueOnce(macStatus(true)).mockResolvedValue(macStatus(false));
    watchHaloClosedOnMac({ readStatus, onClosed });

    await vi.advanceTimersByTimeAsync(1_499);
    expect(readStatus).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(readStatus).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(onClosed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(onClosed).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("treats a failed read as unconfirmed and tries again", async () => {
    const { readStatus, onClosed } = setup();
    readStatus.mockRejectedValueOnce(new Error("unreachable")).mockResolvedValue(macStatus(false));
    watchHaloClosedOnMac({ readStatus, onClosed });

    await vi.advanceTimersByTimeAsync(1_500);
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(onClosed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("makes no read when stopped before the first check", async () => {
    const { readStatus, onClosed } = setup();
    const stop = watchHaloClosedOnMac({ readStatus, onClosed });

    await vi.advanceTimersByTimeAsync(1_000);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readStatus).not.toHaveBeenCalled();
  });

  it("aborts an in-flight read when stopped and ignores its late answer", async () => {
    const { readStatus, onClosed } = setup();
    const pending = Promise.withResolvers<HaloMacStatus>();
    readStatus.mockReturnValue(pending.promise);
    const stop = watchHaloClosedOnMac({ readStatus, onClosed });

    await vi.advanceTimersByTimeAsync(1_500);
    const signal = readStatus.mock.calls[0]?.[0];
    expect(signal?.aborted).toBe(false);
    stop();
    expect(signal?.aborted).toBe(true);

    pending.resolve(macStatus(false));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onClosed).not.toHaveBeenCalled();
    expect(readStatus).toHaveBeenCalledTimes(1);
  });
});

describe("scheduleHaloReconnect", () => {
  it("retries every target environment at 1500 ms and 4000 ms", () => {
    vi.useFakeTimers();
    const retry = vi.fn<(id: EnvironmentId) => void>();
    const timers: { current: Array<ReturnType<typeof setTimeout>> } = { current: [] };

    scheduleHaloReconnect([MAC_ENV_ID, OTHER_ENV_ID], retry, timers);
    expect(timers.current).toHaveLength(2);

    vi.advanceTimersByTime(1_499);
    expect(retry).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(retry.mock.calls).toEqual([[MAC_ENV_ID], [OTHER_ENV_ID]]);

    vi.advanceTimersByTime(2_499);
    expect(retry).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    expect(retry.mock.calls).toEqual([[MAC_ENV_ID], [OTHER_ENV_ID], [MAC_ENV_ID], [OTHER_ENV_ID]]);
  });
});
