import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  HALO_RESUME_QUIET_MS,
  haloQuietPhase,
  haloResumeCountAtom,
  haloResumeQuietAtom,
  haloSuppressesConnectionBanner,
  haloSuppressesRowConnectionStatus,
} from "./haloResumeQuiet.halo";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("haloResumeQuiet", () => {
  it("starts quiet on startup and expires after 6 seconds", () => {
    vi.useFakeTimers();
    const registry = AtomRegistry.make();
    try {
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
      vi.advanceTimersByTime(HALO_RESUME_QUIET_MS - 1);
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(registry.get(haloResumeQuietAtom)).toBe(false);
    } finally {
      registry.dispose();
    }
  });

  it("re-arms on desktop onSystemResume and visibilitychange return to visible", () => {
    vi.useFakeTimers();
    const resumeListeners = new Set<() => void>();
    const visibilityListeners = new Set<() => void>();
    let visibilityState: DocumentVisibilityState = "hidden";

    vi.stubGlobal("window", {
      desktopBridge: {
        onSystemResume: (listener: () => void) => {
          resumeListeners.add(listener);
          return () => {
            resumeListeners.delete(listener);
          };
        },
      },
    });
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (event: string, listener: () => void) => {
        if (event === "visibilitychange") visibilityListeners.add(listener);
      },
      removeEventListener: (event: string, listener: () => void) => {
        if (event === "visibilitychange") visibilityListeners.delete(listener);
      },
    });

    const registry = AtomRegistry.make();
    try {
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
      vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
      expect(registry.get(haloResumeQuietAtom)).toBe(false);

      // System resume re-arms the 6s quiet window.
      for (const listener of resumeListeners) listener();
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
      vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
      expect(registry.get(haloResumeQuietAtom)).toBe(false);

      // Hidden visibilitychange does NOT arm; returning to visible DOES arm.
      visibilityState = "hidden";
      for (const listener of visibilityListeners) listener();
      expect(registry.get(haloResumeQuietAtom)).toBe(false);

      visibilityState = "visible";
      for (const listener of visibilityListeners) listener();
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
      vi.advanceTimersByTime(HALO_RESUME_QUIET_MS);
      expect(registry.get(haloResumeQuietAtom)).toBe(false);

      // Manual count bump also re-arms.
      registry.set(haloResumeCountAtom, 1);
      expect(registry.get(haloResumeQuietAtom)).toBe(true);
    } finally {
      registry.dispose();
    }
  });

  it("suppresses routine reconnect/error blips while keeping approvals and steady-state offline visible", () => {
    expect(haloQuietPhase("connecting", true)).toBe("connected");
    expect(haloQuietPhase("reconnecting", true)).toBe("connected");
    expect(haloQuietPhase("error", true)).toBe("error");
    expect(haloQuietPhase("reconnecting", false)).toBe("reconnecting");

    expect(haloSuppressesConnectionBanner("connecting", true, false)).toBe(true);
    expect(haloSuppressesConnectionBanner("reconnecting", true, false)).toBe(true);
    expect(haloSuppressesConnectionBanner("error", true, false)).toBe(true);
    expect(haloSuppressesConnectionBanner("error", true, true)).toBe(false);
    expect(haloSuppressesConnectionBanner("error", false, false)).toBe(false);

    expect(haloSuppressesRowConnectionStatus("connecting", true)).toBe(true);
    expect(haloSuppressesRowConnectionStatus("reconnecting", true)).toBe(true);
    expect(haloSuppressesRowConnectionStatus("offline", true)).toBe(false);
    expect(haloSuppressesRowConnectionStatus("reconnecting", false)).toBe(false);
  });
});
