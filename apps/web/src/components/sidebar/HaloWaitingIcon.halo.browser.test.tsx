import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { TopStatusIcon } from "./SidebarThreadRow";

it("draws a waiting chat as a still dashed circle in its lead model's color", async () => {
  await using screen = await render(<TopStatusIcon icon="waiting" workingColor="#d97757" />);

  expect(screen.container.querySelector("[data-halo-working-dots]")).toBeNull();
  const icon = screen.container.querySelector<SVGElement>("[data-halo-waiting-icon]")!;
  expect(getComputedStyle(icon).color).toBe("rgb(217, 119, 87)");
  expect(getComputedStyle(icon).animationName).toBe("none");
});

it("takes the row's muted color when the model has none", async () => {
  await using screen = await render(
    <span style={{ color: "rgb(1, 2, 3)" }}>
      <TopStatusIcon icon="waiting" />
    </span>,
  );

  const icon = screen.container.querySelector<SVGElement>("[data-halo-waiting-icon]")!;
  expect(getComputedStyle(icon).color).toBe("rgb(1, 2, 3)");
});
