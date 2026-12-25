import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import type { VisitedShell } from "./threadVisits.ts";

function newerIso(
  left: string | null | undefined,
  right: string | null | undefined,
): string | null {
  if (!left) return right ?? null;
  if (!right) return left;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isNaN(leftMs)) return right;
  if (Number.isNaN(rightMs)) return left;
  return rightMs > leftMs ? right : left;
}

/**
 * Combines the shell snapshot with newer timestamps from the open thread's detail stream so a
 * thread read before the shell list finishes syncing (or before the thread appears in the shell)
 * still records a visit covering the message the user actually saw.
 */
export function mergeVisitShellWithDetail(input: {
  readonly ref: ScopedThreadRef;
  readonly shell: VisitedShell | null;
  readonly detailUpdatedAt: DateTime.Utc | null;
  readonly detailLastVisitedAt: DateTime.Utc | null;
  readonly detailLatestRunCompletedAt: string | null;
}): VisitedShell | null {
  const detailUpdatedAtIso =
    input.detailUpdatedAt === null ? null : DateTime.formatIso(input.detailUpdatedAt);
  const detailCompletedAt = input.detailLatestRunCompletedAt;

  if (input.shell === null) {
    const updatedAt = newerIso(detailUpdatedAtIso, detailCompletedAt);
    if (updatedAt === null) return null;
    return {
      environmentId: input.ref.environmentId,
      id: input.ref.threadId,
      updatedAt,
      lastVisitedAt:
        input.detailLastVisitedAt === null ? null : DateTime.formatIso(input.detailLastVisitedAt),
      latestRun: detailCompletedAt === null ? null : { completedAt: detailCompletedAt },
    };
  }

  const updatedAt =
    newerIso(newerIso(input.shell.updatedAt, detailUpdatedAtIso), detailCompletedAt) ??
    input.shell.updatedAt;
  const shellCompletedAt = input.shell.latestRun?.completedAt ?? null;
  const completedAt = newerIso(shellCompletedAt, detailCompletedAt);
  const sameCompletedAt = completedAt === shellCompletedAt;
  if (updatedAt === input.shell.updatedAt && sameCompletedAt) {
    return input.shell;
  }
  return {
    ...input.shell,
    updatedAt,
    latestRun: sameCompletedAt
      ? input.shell.latestRun
      : completedAt === null
        ? null
        : { completedAt },
  };
}

/**
 * True once the environment has an active connection whose post-resume probe (if any) has
 * settled, preventing visit commands from failing immediately on cold start or wake.
 */
export function createVisitReadyAtom<E>(options: {
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly unconfirmedAtom?: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}): (environmentId: EnvironmentId) => Atom.Atom<boolean> {
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const connection = AsyncResult.getOrElse(
        get(options.connectionStateAtom(environmentId)),
        () => null,
      );
      if (connection?.phase !== "connected") return false;
      return options.unconfirmedAtom ? !get(options.unconfirmedAtom(environmentId)) : true;
    }).pipe(Atom.withLabel(`thread-visit-ready:${environmentId}`)),
  );
}

/** True only while the mobile app is active in the foreground (not suspended or transitioning). */
export function createAppActiveViewingAtom(options: {
  readonly current: () => string;
  readonly subscribe: (onChange: () => void) => () => void;
}): Atom.Atom<boolean> {
  const isActive = () => options.current() === "active";
  return Atom.make((get) => {
    get.addFinalizer(options.subscribe(() => get.setSelf(isActive())));
    return isActive();
  }).pipe(Atom.withLabel("app-active-thread-viewing"));
}
