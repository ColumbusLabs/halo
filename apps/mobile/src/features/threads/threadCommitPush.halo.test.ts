import { expect, it } from "vite-plus/test";
import { threadCommitPush } from "./threadCommitPush.halo";

const status = {
  isRepo: true,
  refName: "main",
  hasPrimaryRemote: true,
  hasUpstream: true,
  isDefaultRef: true,
  behindCount: 0,
  aheadCount: 0,
  hasWorkingTreeChanges: true,
};
const ready = { status, completedAt: "2026-12-11T16:00:00Z", busy: false, canWrite: true };

it("only offers the checkout action after the turn ends and the connection can write", () => {
  expect(threadCommitPush({ ...ready, completedAt: null })).toBeNull();
  expect(threadCommitPush({ ...ready, busy: true })).toBeNull();
  expect(threadCommitPush({ ...ready, canWrite: false })).toBeNull();
  expect(threadCommitPush({ ...ready, status: null })).toBeNull();
  expect(threadCommitPush(ready)).toEqual({
    action: "commit_push",
    expectedBranch: "main",
    confirm: true,
  });
});
it("switches to push after a local commit, then disappears when synced", () => {
  const clean = { ...status, hasWorkingTreeChanges: false };
  expect(threadCommitPush({ ...ready, status: { ...clean, aheadCount: 1 } })).toEqual({
    action: "push",
    expectedBranch: "main",
    confirm: true,
  });
  expect(threadCommitPush({ ...ready, status: clean })).toBeNull();
});
it("pushes a new feature branch without opening a PR and avoids unsafe checkouts", () => {
  const feature = { ...status, isDefaultRef: false, refName: "feat/ui", hasUpstream: false };
  expect(threadCommitPush({ ...ready, status: feature })).toEqual({
    action: "commit_push",
    expectedBranch: "feat/ui",
    confirm: false,
  });
  for (const checkout of [
    { ...feature, hasPrimaryRemote: false },
    { ...status, refName: null },
    { ...status, behindCount: 1, aheadCount: 1 },
    { ...status, isRepo: false },
  ]) {
    expect(threadCommitPush({ ...ready, status: checkout })).toBeNull();
  }
});
