import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  HALO_RESUME_QUIET_MS,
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
