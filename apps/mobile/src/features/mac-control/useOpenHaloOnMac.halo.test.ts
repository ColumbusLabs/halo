import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { MacAgentCredentialsState, SavedMacAgentCredentials } from "./macAgentStorage.halo";
import { scheduleHaloReconnect, shouldOfferOpenHaloOnMac } from "./openHaloOnMacLogic.halo";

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

describe("scheduleHaloReconnect", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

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
