import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import * as Atom from "effect/reactivity/Atom";

/** Covers a wake/resume probe plus the reconnect it can lead to. */
export const HALO_RESUME_QUIET_MS = 6_000;

/** Bump to manually arm a fresh quiet window (used by tests and resume hooks). */
export const haloResumeCountAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("halo-web-resume-count"),
);

const resumeEventListeners = new Set<() => void>();
let removeGlobalResumeListeners: (() => void) | null = null;

function notifyHaloResume(): void {
  for (const listener of resumeEventListeners) listener();
}

function subscribeHaloResumeEvents(listener: () => void): () => void {
  resumeEventListeners.add(listener);
  if (removeGlobalResumeListeners === null) {
    const stops: Array<() => void> = [];
    if (typeof document !== "undefined") {
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          notifyHaloResume();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      stops.push(() => document.removeEventListener("visibilitychange", onVisibilityChange));
    }
    if (
      typeof window !== "undefined" &&
      typeof window.desktopBridge?.onSystemResume === "function"
    ) {
      const unsubscribeResume = window.desktopBridge.onSystemResume(notifyHaloResume);
      stops.push(unsubscribeResume);
    }
    removeGlobalResumeListeners = () => {
      for (const stop of stops) stop();
    };
  }
  return () => {
    resumeEventListeners.delete(listener);
    if (resumeEventListeners.size === 0) {
      removeGlobalResumeListeners?.();
      removeGlobalResumeListeners = null;
    }
  };
}

/**
 * True for 6 seconds after app startup, desktop system resume (`onSystemResume`),
 * and browser tab return to visible (`visibilitychange`).
 */
export const haloResumeQuietAtom = Atom.make((get): boolean => {
  get(haloResumeCountAtom);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      get.setSelf(false);
    }, HALO_RESUME_QUIET_MS);
  };
  arm();
  const unsubscribe = subscribeHaloResumeEvents(() => {
    get.setSelf(true);
    arm();
  });
  get.addFinalizer(() => {
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe();
  });
  return true;
}).pipe(Atom.keepAlive, Atom.withLabel("halo-web-resume-quiet"));

const haloResumeQuietInactiveAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("halo-web-resume-quiet-inactive"),
);

/**
 * Pass `active = false` on steady-state connected rows/banners so they subscribe to a static
 * false atom and skip re-rendering when the 6-second quiet window ends.
 */
export function useHaloResumeQuiet(active = true): boolean {
  return useAtomValue(active ? haloResumeQuietAtom : haloResumeQuietInactiveAtom);
}

function isHaloRoutineReconnectPhase(phase: EnvironmentConnectionPhase | undefined): boolean {
  return phase === "connecting" || phase === "reconnecting";
}

export function haloQuietPhase(
  phase: EnvironmentConnectionPhase,
  quiet: boolean,
): EnvironmentConnectionPhase {
  return quiet && isHaloRoutineReconnectPhase(phase) ? "connected" : phase;
}

/** Suppresses routine reconnect warnings and transient post-wake error blips during quiet resume. */
export function haloSuppressesConnectionBanner(
  phase: EnvironmentConnectionPhase | undefined,
  quiet: boolean,
  awaitingApproval: boolean,
): boolean {
  if (!quiet || awaitingApproval) return false;
  return phase === "connecting" || phase === "reconnecting" || phase === "error";
}

/** Suppresses `Connecting` / `Reconnecting` row churn during quiet resume. */
export function haloSuppressesRowConnectionStatus(
  status: "connecting" | "reconnecting" | "offline" | null,
  quiet: boolean,
): boolean {
  return quiet && (status === "connecting" || status === "reconnecting");
}
