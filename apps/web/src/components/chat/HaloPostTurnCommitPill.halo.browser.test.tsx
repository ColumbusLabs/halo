import "~/index.css";
import { it, expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { HaloCommitAction } from "./HaloPostTurnCommitPill.halo";

it("invalidates confirmation after eligibility changes and keeps the push-only progress label", async () => {
  const run = vi.fn();
  const state = {
    action: "push",
    expectedBranch: "main",
    confirm: true,
    aheadCount: 1,
    hasWorkingTreeChanges: false,
  } as const;
  const pill = <HaloCommitAction state={state} submittingAction={null} onExecute={run} />;
  await using screen = await render(pill);
  const dialog = page.getByRole("dialog");
  const push = screen.getByRole("button", { name: "Push", exact: true });
  await push.click();
  await expect.element(dialog).toBeVisible();
  await screen.rerender(
    <HaloCommitAction
      state={{ ...state, expectedBranch: "other" }}
      submittingAction={null}
      onExecute={run}
    />,
  );
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.rerender(pill);
  await push.click();
  await expect.element(dialog).toBeVisible();
  await screen.rerender(<HaloCommitAction state={null} submittingAction={null} onExecute={run} />);
  await screen.rerender(pill);
  await expect.element(dialog).not.toBeInTheDocument();
  expect(run).not.toHaveBeenCalled();
  await screen.rerender(<HaloCommitAction state={null} submittingAction="push" onExecute={run} />);
  await expect.element(screen.getByRole("button", { name: "Pushing…" })).toBeDisabled();
});
