import { useState } from "react";
import { type FixedTimeDraftRow } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { HaloFixedTimesControls } from "./HaloFixedTimesControls.halo";

function Editor({ supported }: { supported: boolean }) {
  const [draft, setDraft] = useState({
    timeOfDay: "07:37",
    extraTimesOfDay: [] as ReadonlyArray<FixedTimeDraftRow>,
  });
  return (
    <HaloFixedTimesControls
      {...draft}
      supportsFixedTimes={supported}
      runAtZone="EST"
      disabled={false}
      onChange={setDraft}
    />
  );
}

it("gates adding a time on server support and keeps the remaining time when removing the first", async () => {
  await using screen = await render(<Editor supported={false} />);
  const add = screen.getByRole("button", { name: "Add time" });
  await expect.element(add).not.toBeInTheDocument();
  await screen.rerender(<Editor supported />);
  await userEvent.click(add);
  await screen.getByLabelText("Run time 2").fill("14:37");
  await userEvent.click(screen.getByRole("button", { name: "Remove time 1" }));
  await expect.element(screen.getByLabelText("Run at")).toHaveValue("14:37");
  await expect.element(screen.getByRole("button", { name: /Remove time/ })).not.toBeInTheDocument();
});
