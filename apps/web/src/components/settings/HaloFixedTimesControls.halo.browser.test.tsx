import { useState } from "react";
import {
  createFixedTimeDraftRow,
  MAX_FIXED_TIMES_OF_DAY,
  type FixedTimeDraftRow,
  type FixedTimesSupportState,
} from "@t3tools/contracts/fixedTimes.halo";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { HaloFixedTimesControls } from "./HaloFixedTimesControls.halo";

function Editor({
  support,
  initialExtras = [],
}: {
  support: FixedTimesSupportState;
  initialExtras?: ReadonlyArray<FixedTimeDraftRow>;
}) {
  const [draft, setDraft] = useState({
    timeOfDay: "07:37",
    extraTimesOfDay: initialExtras,
  });
  return (
    <HaloFixedTimesControls
      {...draft}
      fixedTimesSupport={support}
      runAtZone="EST"
      disabled={false}
      onChange={setDraft}
    />
  );
}

it("treats unknown separately from unsupported, gates adding times, and keeps remaining time on removal", async () => {
  await using screen = await render(
    <Editor support="unknown" initialExtras={[createFixedTimeDraftRow("14:37")]} />,
  );
  const add = screen.getByRole("button", { name: "Add time" });
  const unsupportedNotice = screen.getByText(
    "This environment supports one fixed time per task. Remove extra times to save here.",
  );
  await expect.element(add).not.toBeInTheDocument();
  await expect.element(unsupportedNotice).not.toBeInTheDocument();

  await screen.rerender(<Editor support="unsupported" />);
  await expect.element(add).not.toBeInTheDocument();
  await expect.element(unsupportedNotice).toBeVisible();

  await screen.rerender(<Editor support="supported" />);
  await expect.element(unsupportedNotice).not.toBeInTheDocument();
  await userEvent.click(add);
  await screen.getByLabelText("Run time 3").fill("20:00");
  await userEvent.click(screen.getByRole("button", { name: "Remove time 1" }));
  await expect.element(screen.getByLabelText("Run at")).toHaveValue("14:37");
  await userEvent.click(screen.getByRole("button", { name: "Remove time 2" }));
  await expect.element(screen.getByRole("button", { name: /Remove time/ })).not.toBeInTheDocument();
});

it("hides Add time once 1440 raw rows are reached", async () => {
  const extras = Array.from({ length: MAX_FIXED_TIMES_OF_DAY - 1 }, () =>
    createFixedTimeDraftRow("09:00"),
  );
  await using screen = await render(<Editor support="supported" initialExtras={extras} />);
  await expect.element(screen.getByRole("button", { name: "Add time" })).not.toBeInTheDocument();
});
