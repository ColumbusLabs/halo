import { describe, expect, it } from "vite-plus/test";

import {
  haloPostTurnCommit,
  latestCompletedRunAt,
  sameCommitTarget,
  type HaloPostTurnCommitCheckout,
} from "./haloPostTurnCommit.halo";

const baseStatus: HaloPostTurnCommitCheckout = {
  isRepo: true,
  refName: "feat/voice-parity",
  hasPrimaryRemote: true,
  hasUpstream: true,
  behindCount: 0,
  aheadCount: 0,
  hasWorkingTreeChanges: false,
  isDefaultRef: false,
};

const completedAt = "2026-12-19T00:00:00.000Z";

describe("latestCompletedRunAt", () => {
  it("returns null while a run is still running or queued, otherwise returns the latest completion time", () => {
    expect(latestCompletedRunAt([])).toBeNull();
    expect(
      latestCompletedRunAt([
        { status: "completed", completedAt: "2026-12-19T00:00:00.000Z" },
        { status: "running", completedAt: null },
      ]),
    ).toBeNull();
    expect(
      latestCompletedRunAt([
        { status: "completed", completedAt: "2026-12-19T00:00:00.000Z" },
        { status: "queued", completedAt: null },
      ]),
    ).toBeNull();
    expect(
      latestCompletedRunAt([
        { status: "completed", completedAt: "2026-12-19T00:00:00.000Z" },
        { status: "completed", completedAt: "2026-12-19T00:05:00.000Z" },
      ]),
    ).toBe("2026-12-19T00:05:00.000Z");
  });
});

describe("haloPostTurnCommit", () => {
  it("offers commit_push without confirmation on a dirty feature branch and never forces PR", () => {
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, hasWorkingTreeChanges: true },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toEqual({
      action: "commit_push",
      expectedBranch: "feat/voice-parity",
      confirm: false,
      aheadCount: 0,
      hasWorkingTreeChanges: true,
    });
  });

  it("offers push when clean with ahead commits", () => {
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, aheadCount: 2 },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toEqual({
      action: "push",
      expectedBranch: "feat/voice-parity",
      confirm: false,
      aheadCount: 2,
      hasWorkingTreeChanges: false,
    });
  });

  it("requires confirmation on the default branch", () => {
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, refName: "main", isDefaultRef: true, hasWorkingTreeChanges: true },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toMatchObject({
      action: "commit_push",
      expectedBranch: "main",
      confirm: true,
    });
  });

  it("vanishes when clean and synced, behind, missing remote, detached, busy, or lacking write scope", () => {
    expect(
      haloPostTurnCommit({ status: baseStatus, completedAt, busy: false, canWrite: true }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, hasWorkingTreeChanges: true, behindCount: 1 },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: {
          ...baseStatus,
          hasWorkingTreeChanges: true,
          hasPrimaryRemote: false,
          hasUpstream: false,
        },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, refName: null, hasWorkingTreeChanges: true },
        completedAt,
        busy: false,
        canWrite: true,
      }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, hasWorkingTreeChanges: true },
        completedAt,
        busy: true,
        canWrite: true,
      }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, hasWorkingTreeChanges: true },
        completedAt,
        busy: false,
        canWrite: false,
      }),
    ).toBeNull();
    expect(
      haloPostTurnCommit({
        status: { ...baseStatus, hasWorkingTreeChanges: true },
        completedAt: null,
        busy: false,
        canWrite: true,
      }),
    ).toBeNull();
  });
});

it("invalidates a pending confirmation when the checkout action changes or disappears", () => {
  const target = {
    action: "push",
    expectedBranch: "main",
    confirm: true,
    aheadCount: 1,
    hasWorkingTreeChanges: false,
  } as const;
  expect(sameCommitTarget(target, { ...target })).toBe(true);
  expect(sameCommitTarget(target, null)).toBe(false);
  expect(sameCommitTarget(target, { ...target, expectedBranch: "other" })).toBe(false);
  expect(sameCommitTarget(target, { ...target, action: "commit_push" })).toBe(false);
  expect(sameCommitTarget(target, { ...target, aheadCount: 2 })).toBe(false);
});
