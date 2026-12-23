import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { type ComponentProps, type ContextType } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { HaloPendingApprovalCard } from "./HaloPendingApprovalCard.halo";
import { TimelineRowCtx } from "./timelineRowContext";

const requestId = RuntimeRequestId.make("approval");
const approval: PendingApproval = {
  requestId,
  requestKind: "command",
  createdAt: "2026-03-17T19:12:28.000Z",
  detail: "rm -rf build",
  responseCapability: "live",
};

type Row = ContextType<typeof TimelineRowCtx>;

function card(props: ComponentProps<typeof HaloPendingApprovalCard>, context: Partial<Row>) {
  return (
    <TimelineRowCtx
      value={
        {
          respondingRequestIds: [],
          canOperateThread: true,
          activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
          ...context,
        } as Row
      }
    >
      <HaloPendingApprovalCard {...props} />
    </TimelineRowCtx>
  );
}

it("sends the decision named on each button", async () => {
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await render(card({ approval }, { onRespondToApproval }));

  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect.element(screen.getByText("rm -rf build", { exact: true })).toBeVisible();
  for (const [name, decision] of [
    ["Allow once", "accept"],
    ["Allow session", "acceptForSession"],
    ["Decline", "decline"],
  ] as const) {
    await screen.getByRole("button", { name, exact: true }).click();
    expect(onRespondToApproval).toHaveBeenLastCalledWith(requestId, decision);
  }
});

it("shows a lasting choice's warning beside its button", async () => {
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await render(
    card(
      {
        approval: {
          ...approval,
          requestKind: "permission",
          appName: "Safari",
          options: [
            { decision: "decline", label: "Deny" },
            {
              decision: "acceptAlways",
              label: "Always allow Safari",
              warning: "Applies to future requests",
            },
          ],
        },
      },
      { onRespondToApproval },
    ),
  );

  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Applies to future requests");
  await screen.getByRole("button", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(requestId, "acceptAlways");
});

it("cannot answer while a reply is in flight, without access, or once the run is gone", async () => {
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await render(
    card({ approval }, { onRespondToApproval, respondingRequestIds: [requestId] }),
  );
  const allow = screen.getByRole("button", { name: "Allow once", exact: true });
  await expect.element(allow).toBeDisabled();

  await screen.rerender(card({ approval }, { onRespondToApproval, canOperateThread: false }));
  await expect.element(allow).toBeDisabled();

  await screen.rerender(
    card(
      { approval: { ...approval, responseCapability: "not_resumable" } },
      { onRespondToApproval },
    ),
  );
  await expect.element(allow).not.toBeInTheDocument();
});
