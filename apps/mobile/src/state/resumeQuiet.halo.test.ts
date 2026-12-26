import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { shouldOfferOpenHaloOnMac } from "../features/mac-control/openHaloOnMacLogic.halo";
import type { MacAgentCredentialsState } from "../features/mac-control/macAgentStorage.halo";
import { connectionFloatingStatus } from "../features/threads/floating-working-status";
import {
  HALO_RESUME_QUIET_MS,
  haloChatPromptPhase,
  haloQuietConnectionPhaseAtom,
  haloQuietPhase,
  haloQuietsWorkspaceStatus,
  haloResumeCountAtom,
  haloResumeQuietAtom,
} from "./resumeQuiet.halo";
import type { WorkspaceState } from "./workspaceModel";

const ID = EnvironmentId.make("environment-1");

function makeRegistry() {
  const registry = AtomRegistry.make();
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("haloQuietPhase", () => {
  it.each(["connecting", "reconnecting"] as const)("hides %s only while quiet", (phase) => {
    expect(haloQuietPhase(phase, true)).toBe("connected");
    expect(haloQuietPhase(phase, false)).toBe(phase);
  });

  it.each(["offline", "error", "unsupported", "available", "connected"] as const)(
    "never changes %s",
    (phase) => {
      expect(haloQuietPhase(phase, true)).toBe(phase);
      expect(haloQuietPhase(phase, false)).toBe(phase);
    },
  );
});

describe("haloChatPromptPhase", () => {
  const macCredentialsState: MacAgentCredentialsState = {
    status: "ready",
    entries: [
      {
        baseUrl: "https://workstation.tail1234.ts.net/_halo-mac",
        token: "0123456789abcdef0123456789abcdef",
        environmentId: ID,
        source: "auto",
      },
    ],
    selectedKey: `env:${ID}`,
    dismissedTokenHashes: [],
  };

  function chatPrompts(
    phase: EnvironmentConnectionPhase,
    quiet: boolean,
    error: string | null = null,
  ) {
    const promptPhase = haloChatPromptPhase(phase, quiet);
    return {
      promptPhase,
      floatingStatus: connectionFloatingStatus({
        connectionError: error,
        connectionState: promptPhase,
        environmentLabel: "Mac",
        onReconnect: () => {},
      }),
      offersOpenHaloOnMac: shouldOfferOpenHaloOnMac({
        credentialsState: macCredentialsState,
        environmentId: ID,
        phase: promptPhase,
      }),
    };
  }

  it.each(["available", "connecting", "reconnecting"] as const)(
    "hides %s only while quiet",
    (phase) => {
      expect(haloChatPromptPhase(phase, true)).toBe("connected");
      expect(haloChatPromptPhase(phase, false)).toBe(phase);
    },
  );

  it.each(["offline", "error", "unsupported", "connected"] as const)(
    "never changes %s",
    (phase) => {
      expect(haloChatPromptPhase(phase, true)).toBe(phase);
      expect(haloChatPromptPhase(phase, false)).toBe(phase);
    },
  );

  it("suppresses launch disconnect prompts while runtime falls back to available or links", () => {
    using scope = makeRegistry();
    const quiet = () => scope.registry.get(haloResumeQuietAtom);

    for (const phase of ["available", "connecting", "reconnecting"] as const) {
      const result = chatPrompts(phase, quiet());
      expect(result.promptPhase).toBe("connected");
      expect(result.floatingStatus).toBeNull();
      expect(result.offersOpenHaloOnMac).toBe(false);
    }
  });

  it("stays quiet through successful linking during launch and after the window expires", () => {
    using scope = makeRegistry();
    const quiet = () => scope.registry.get(haloResumeQuietAtom);

    expect(chatPrompts("available", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
    vi.advanceTimersByTime(1_000);
    expect(chatPrompts("connecting", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
    vi.advanceTimersByTime(1_000);
    expect(chatPrompts("connected", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });

    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
    expect(quiet()).toBe(false);
    expect(chatPrompts("connected", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
  });

  it("re-suppresses available and reconnecting prompts on resume from the background", () => {
    using scope = makeRegistry();
    const quiet = () => scope.registry.get(haloResumeQuietAtom);

    expect(quiet()).toBe(true);
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
    expect(quiet()).toBe(false);
    expect(chatPrompts("available", quiet())).toMatchObject({
      floatingStatus: { kind: "connection", label: "Mac is not connected" },
      offersOpenHaloOnMac: true,
    });

    scope.registry.update(haloResumeCountAtom, (count) => count + 1);
    expect(quiet()).toBe(true);
    expect(chatPrompts("available", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
    expect(chatPrompts("reconnecting", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
  });

  it("recovers normal disconnect prompts when disconnection persists past the quiet window", () => {
    using scope = makeRegistry();
    const quiet = () => scope.registry.get(haloResumeQuietAtom);

    expect(quiet()).toBe(true);
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS - 1);
    expect(chatPrompts("available", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });
    expect(chatPrompts("reconnecting", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: false,
    });

    vi.advanceTimersByTime(1);
    expect(quiet()).toBe(false);
    expect(chatPrompts("available", quiet())).toMatchObject({
      floatingStatus: { kind: "connection", label: "Mac is not connected" },
      offersOpenHaloOnMac: true,
    });
    expect(chatPrompts("reconnecting", quiet())).toMatchObject({
      floatingStatus: null,
      offersOpenHaloOnMac: true,
    });
  });

  it("passes real failures through immediately even during the quiet window", () => {
    using scope = makeRegistry();
    expect(scope.registry.get(haloResumeQuietAtom)).toBe(true);

    expect(chatPrompts("error", true, "Timed out")).toMatchObject({
      promptPhase: "error",
      floatingStatus: { kind: "connection", label: "Failed to connect to Mac: Timed out" },
      offersOpenHaloOnMac: true,
    });
    expect(chatPrompts("offline", true)).toMatchObject({
      promptPhase: "offline",
      floatingStatus: { kind: "connection", label: "You are offline" },
      offersOpenHaloOnMac: false,
    });
    expect(chatPrompts("unsupported", true)).toMatchObject({
      promptPhase: "unsupported",
      floatingStatus: { kind: "connection", label: "Client not supported" },
      offersOpenHaloOnMac: false,
    });
  });
});

describe("haloQuietsWorkspaceStatus", () => {
  const idle: WorkspaceState = {
    isLoadingConnections: false,
    hasConnections: true,
    hasReadyEnvironment: false,
    hasConnectingEnvironment: false,
    connectingEnvironments: [],
    connectionState: "available",
    connectionError: null,
    networkStatus: "online",
    hasLoadedShellSnapshot: true,
    hasPendingShellSnapshot: false,
    hasSyncingConnectedEnvironment: false,
    shellSnapshotError: null,
  };

  it.each<[string, Partial<WorkspaceState>, boolean]>([
    // A reconnecting environment keeps its last failure.
    ["connecting", { hasConnectingEnvironment: true, connectionError: "Timed out" }, true],
    ["ready", { hasReadyEnvironment: true, hasSyncingConnectedEnvironment: true }, true],
    ["pending shell", { hasPendingShellSnapshot: true }, true],
    ["offline", { networkStatus: "offline", hasConnectingEnvironment: true }, false],
    ["blocked", { connectionError: "Sign in again", hasPendingShellSnapshot: true }, false],
    ["not connected", {}, false],
  ])("%s", (_name, state, expected) => {
    expect(haloQuietsWorkspaceStatus({ ...idle, ...state })).toBe(expected);
  });
});

describe("haloResumeQuietAtom", () => {
  it("is quiet after launch and after each return from the background", () => {
    using scope = makeRegistry();
    const quiet = () => scope.registry.get(haloResumeQuietAtom);
    expect(quiet()).toBe(true);
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS - 1);
    expect(quiet()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(quiet()).toBe(false);

    scope.registry.update(haloResumeCountAtom, (count) => count + 1);
    expect(quiet()).toBe(true);
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
    expect(quiet()).toBe(false);
  });

  it("restarts the full window on a return during one", () => {
    using scope = makeRegistry();
    const seen: Array<boolean> = [];
    scope.registry.subscribe(haloResumeQuietAtom, (value) => seen.push(value), {
      immediate: true,
    });
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS - 1_000);
    scope.registry.update(haloResumeCountAtom, (count) => count + 1);
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS - 1);
    expect(seen).toEqual([true]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([true, false]);
  });
});

describe("haloQuietConnectionPhaseAtom", () => {
  it("shows a reconnect only once the window ends", () => {
    using scope = makeRegistry();
    const source = Atom.make<EnvironmentConnectionPhase | undefined>("reconnecting");
    const phase = haloQuietConnectionPhaseAtom(() => source)(ID);
    const seen: Array<EnvironmentConnectionPhase | undefined> = [];
    scope.registry.subscribe(phase, (value) => seen.push(value), { immediate: true });
    vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
    expect(seen).toEqual(["connected", "reconnecting"]);
  });

  it.each(["offline", "error", undefined] as const)("passes %s through while quiet", (value) => {
    using scope = makeRegistry();
    const source = Atom.make<EnvironmentConnectionPhase | undefined>(value);
    expect(scope.registry.get(haloResumeQuietAtom)).toBe(true);
    expect(scope.registry.get(haloQuietConnectionPhaseAtom(() => source)(ID))).toBe(value);
  });
});
