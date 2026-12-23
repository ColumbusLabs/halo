import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HaloMacStatus } from "@t3tools/contracts/haloMacAgent.halo";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { MacAgentCredentialsState, SavedMacAgentCredentials } from "./macAgentStorage.halo";
import {
  haloClosedOnMac,
  scheduleHaloReconnect,
  shouldOfferOpenHaloOnMac,
  watchHaloClosedOnMac,
} from "./openHaloOnMacLogic.halo";

const MAC_ENV_ID = EnvironmentId.make("env-mac");
const OTHER_ENV_ID = EnvironmentId.make("env-other");

function readyState(credentials: SavedMacAgentCredentials | null): MacAgentCredentialsState {
  return {
    status: "ready",
    credentials,
    dismissedTokenHashes: [],
  };
}

const AUTO_CREDENTIALS: SavedMacAgentCredentials = {
  baseUrl: "https://workstation.tail1234.ts.net/_halo-mac",
  token: "0123456789abcdef0123456789abcdef",
  environmentId: MAC_ENV_ID,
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

  it("offers the button for manual pairings with no environmentId bound", () => {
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

  it("hides the button when credentials are null or still loading", () => {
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
