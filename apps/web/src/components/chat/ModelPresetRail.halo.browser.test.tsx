import "~/index.css";

import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");
const environmentId = EnvironmentId.make("environment-1");

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useConnectedEnvironmentIds: () => ["environment-1"],
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentSettings: () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    haloModelPresets: [
      { id: "first", label: "First", selection: { instanceId, model: "alpha" } },
      { id: "second", label: "Second", selection: { instanceId, model: "beta" } },
      { id: "third", label: "Third", selection: { instanceId, model: "removed" } },
    ],
  }),
}));

const model = (slug: string, name: string) => ({
  slug,
  name,
  isCustom: false,
  capabilities: {},
});

const entries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [model("alpha", "Alpha"), model("beta", "Beta")],
    slashCommands: [],
    skills: [],
  },
]);

function Picker() {
  const [selection, setSelection] = useState<ModelSelection>(
    createModelSelection(instanceId, "alpha"),
  );
  return (
    // The composer sits at the bottom of the window, with the rail centered above it.
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2">
      <output aria-label="Selected model">{selection.model}</output>
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={new Map([[instanceId, entries[0]!.models]])}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={() => {}}
        haloPresetRail={{
          current: selection,
          reportedSelection: null,
          runtimeMode: "full-access",
          onApply: setSelection,
        }}
      />
    </div>
  );
}

const chip = () => page.getByRole("button", { name: "Choose model" });
const rail = () => page.getByRole("radiogroup", { name: "Model presets" });
const stop = (name: string) => page.getByRole("radio", { name });
const header = () => page.getByRole("button", { name: "All models" });

it("centers the rail over the chip and ignores hover without pressing", async () => {
  await using screen = await render(<Picker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  await chip().click();
  await expect.element(rail()).toBeVisible();

  const chipRect = (await chip().element()).getBoundingClientRect();
  const popup = document.querySelector<HTMLElement>("[data-model-preset-rail]")!.parentElement!;
  const popupRect = popup.getBoundingClientRect();
  const chipCenter = chipRect.left + chipRect.width / 2;
  const popupCenter = popupRect.left + popupRect.width / 2;
  expect(Math.abs(popupCenter - chipCenter)).toBeLessThan(4);

  const thumb = document.querySelector<HTMLElement>("[data-model-preset-thumb]")!;
  const initialThumbLeft = thumb.style.left;

  await stop("Second").hover();
  await expect.element(header().getByText("First")).toBeVisible();
  expect(thumb.style.left).toBe(initialThumbLeft);
  await expect.element(selected).toHaveTextContent("alpha");
});

it("drags across the track to preview and applies on release", async () => {
  await using screen = await render(<Picker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  await chip().click();
  await expect.element(rail()).toBeVisible();

  const railEl = await rail().element();
  const firstRect = (await stop("First").element()).getBoundingClientRect();
  const secondRect = (await stop("Second").element()).getBoundingClientRect();
  const y = firstRect.top + firstRect.height / 2;
  const startX = firstRect.left + firstRect.width / 2;
  const secondX = secondRect.left + secondRect.width / 2;

  railEl.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: startX,
      clientY: y,
    }),
  );
  railEl.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: secondX,
      clientY: y,
    }),
  );

  await expect.element(header().getByText("Second")).toBeVisible();
  await expect.element(selected).toHaveTextContent("alpha");

  railEl.dispatchEvent(
    new PointerEvent("pointerup", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: secondX,
      clientY: y,
    }),
  );

  await expect.element(selected).toHaveTextContent("beta");
  await expect.element(rail()).not.toBeInTheDocument();
});

it("applies a clicked stop and leaves an unavailable one alone", async () => {
  await using screen = await render(<Picker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  await chip().click();
  await expect.element(rail()).toBeVisible();
  await expect.element(stop("First")).toHaveAttribute("aria-checked", "true");

  await expect.element(stop("Third, Unavailable")).toHaveAttribute("aria-disabled", "true");
  await stop("Third, Unavailable").click({ force: true });
  await expect.element(selected).toHaveTextContent("alpha");
  await expect.element(rail()).toBeVisible();

  await stop("Second").click();
  await expect.element(selected).toHaveTextContent("beta");
  await expect.element(rail()).not.toBeInTheDocument();
});

it("previews with the arrow keys, applies with Enter and closes with Escape", async () => {
  await using screen = await render(<Picker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  await chip().click();
  await expect.element(stop("First")).toHaveFocus();

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(stop("Second")).toHaveFocus();
  await expect
    .element(page.getByRole("button", { name: "All models" }).getByText("Second"))
    .toBeVisible();
  expect(document.querySelector("[data-model-preset-thumb]")).not.toBeNull();
  await expect.element(selected).toHaveTextContent("alpha");
  await userEvent.keyboard("{Escape}");
  await expect.element(rail()).not.toBeInTheDocument();
  await expect.element(selected).toHaveTextContent("alpha");

  await chip().click();
  await expect.element(stop("First")).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect.element(selected).toHaveTextContent("beta");
  await expect.element(rail()).not.toBeInTheDocument();
});

it("closes on a second chip click and opens the full picker from All models", async () => {
  await using _screen = await render(<Picker />);
  await chip().click();
  await expect.element(rail()).toBeVisible();
  await chip().click();
  await expect.element(rail()).not.toBeInTheDocument();

  await chip().click();
  await page.getByRole("button", { name: "All models" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await expect.element(rail()).not.toBeInTheDocument();
});
