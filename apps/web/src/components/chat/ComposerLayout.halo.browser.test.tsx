import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ComposerFooterModeControls } from "./ComposerFooterControls";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";

const options = runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode));

it("renders the permissions chip with label and chevron when always named in the composer row", async () => {
  await using screen = await render(
    <ComposerFooterModeControls
      runtimeMode="full-access"
      runtimeModeOptions={options}
      accessDisplay="label"
      onRuntimeModeChange={vi.fn()}
    />,
    { router: false }, // no routes involved
  );

  const button = screen.getByRole("button", { name: "Permissions: Full access" });
  await expect.element(button).toBeVisible();
  await expect.element(button).toHaveTextContent("Full access");
  expect(screen.container.querySelector("[data-composer-control-chevron]")).not.toBeNull();

  expect(
    resolveComposerControlsOwnership({
      matchesDefault: false,
      collapsed: false,
      measuredHiddenBlockCount: 0,
    }).accessDisplay,
  ).toBe("label");
});
