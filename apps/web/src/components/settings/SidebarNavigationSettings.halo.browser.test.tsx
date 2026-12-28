import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarNavigationSettings } from "./SidebarNavigationSettings";

const STORAGE_KEY = "t3code.hiddenNavigationEntries";

function withCleanHiddenEntries(): Disposable {
  localStorage.removeItem(STORAGE_KEY);
  return {
    [Symbol.dispose]() {
      localStorage.removeItem(STORAGE_KEY);
    },
  };
}

describe("SidebarNavigationSettings (Halo)", () => {
  it("omits Usage and toggles the remaining sidebar entries", async () => {
    using _cleanup = withCleanHiddenEntries();
    await page.viewport(900, 600);
    await using screen = await render(<SidebarNavigationSettings />);

    const trigger = screen.getByRole("button", {
      name: "Navigation entries: Pull requests, Issues",
    });
    await expect.element(trigger).toBeVisible();
    await userEvent.click(trigger);

    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Usage" }))
      .not.toBeInTheDocument();

    const issuesItem = page.getByRole("menuitemcheckbox", { name: "Issues" });
    await expect.element(issuesItem).toHaveAttribute("aria-checked", "true");
    await userEvent.click(issuesItem);
    await expect.element(issuesItem).toHaveAttribute("aria-checked", "false");

    await expect
      .element(screen.getByRole("button", { name: "Navigation entries: Pull requests" }))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");
    const resetButton = screen.getByRole("button", { name: "Show all navigation entries" });
    await expect.element(resetButton).toBeVisible();
    await userEvent.click(resetButton);

    await expect
      .element(screen.getByRole("button", { name: "Navigation entries: Pull requests, Issues" }))
      .toBeVisible();
    await expect.element(resetButton).not.toBeInTheDocument();
  });

  it("ignores a stored usage entry when computing visible count and reset state", async () => {
    using _cleanup = withCleanHiddenEntries();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(["usage"]));
    await page.viewport(900, 600);
    await using screen = await render(<SidebarNavigationSettings />);

    await expect
      .element(screen.getByRole("button", { name: "Navigation entries: Pull requests, Issues" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Show all navigation entries" }))
      .not.toBeInTheDocument();
  });
});
