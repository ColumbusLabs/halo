import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import type { WorkspaceState } from "./workspaceModel";

/** Covers a resume probe plus the reconnect it can lead to. */
export const HALO_RESUME_QUIET_MS = 6_000;

/** `App.tsx` adds one for each return from the background. */
export const haloResumeCountAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("halo-resume-count"),
);

/**
 * True for a short window after launch and after each return from the background. It has its own
 * count because `foregroundReturnsAtom` lives in `threads.ts`, which imports this file.
 */
export const haloResumeQuietAtom = Atom.make((get): boolean => {
  get(haloResumeCountAtom);
  const timer = setTimeout(() => get.setSelf(false), HALO_RESUME_QUIET_MS);
  get.addFinalizer(() => clearTimeout(timer));
  return true;
}).pipe(Atom.keepAlive, Atom.withLabel("halo-resume-quiet"));

function isRoutineReconnect(phase: EnvironmentConnectionPhase | undefined): boolean {
  return phase === "connecting" || phase === "reconnecting";
}

export function haloQuietPhase(
  phase: EnvironmentConnectionPhase,
  quiet: boolean,
): EnvironmentConnectionPhase {
  return quiet && isRoutineReconnect(phase) ? "connected" : phase;
}

/**
 * Chat disconnect prompts also quiet `"available"`, because `useRouteConnectionState` falls back
 * to `"available"` while the runtime loads on launch or resume.
 */
export function haloChatPromptPhase(
  phase: EnvironmentConnectionPhase,
  quiet: boolean,
): EnvironmentConnectionPhase {
  return quiet && phase === "available" ? "connected" : haloQuietPhase(phase, quiet);
}

/** Whether the status the workspace would show is routine progress, not a failure. */
export function haloQuietsWorkspaceStatus(state: WorkspaceState): boolean {
  return (
    state.networkStatus !== "offline" &&
    (state.hasReadyEnvironment ||
      state.hasConnectingEnvironment ||
      (state.connectionError === null && state.hasPendingShellSnapshot))
  );
}

export function haloQuietConnectionPhaseAtom(
  phaseAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentConnectionPhase | undefined>,
) {
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const phase = get(phaseAtom(environmentId));
      // Read only while reconnecting, so connected environments skip the window's end.
      return phase !== undefined && isRoutineReconnect(phase)
        ? haloQuietPhase(phase, get(haloResumeQuietAtom))
        : phase;
    }).pipe(Atom.withLabel(`halo-quiet-connection-phase:${environmentId}`)),
  );
}
