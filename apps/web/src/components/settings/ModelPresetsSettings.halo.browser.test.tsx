import "~/index.css";

import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  updateSettings: vi.fn(),
  addToast: vi.fn(),
  providerSnapshot: {
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      { slug: "alpha", name: "Alpha", isCustom: false, capabilities: {} },
      {
        slug: "beta",
        name: "Beta",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              type: "select" as const,
              id: "reasoningEffort",
              label: "Reasoning",
              role: "reasoning" as const,
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
            {
              type: "select" as const,
              id: "serviceTier",
              label: "Speed",
              options: [
                { id: "standard", label: "Standard", isDefault: true },
                { id: "fast", label: "Fast" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  },
}));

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
    haloModelPresets: null,
  }),
}));

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const configAtom = Atom.make({
    environment: { capabilities: {} },
    providers: [mocks.providerSnapshot],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => configAtom,
    },
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));

vi.mock("../ui/toast", () => ({
  toastManager: { add: mocks.addToast },
}));

import { ModelPresetsSettings } from "./ModelPresetsSettings.halo";

it("clears optimistic presets and warns when an older server drops the preset patch", async () => {
  mocks.updateSettings.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { haloModelPresets: null },
  });
  mocks.addToast.mockReset();

  await using screen = await render(<ModelPresetsSettings environmentId={environmentId} />);
  await expect.element(screen.getByText("No presets yet")).toBeVisible();

  await page.getByRole("button", { name: "Add preset: Choose model" }).click();
  await page.getByRole("option", { name: /Alpha/ }).click();

  await expect.poll(() => mocks.updateSettings.mock.calls.length).toBe(1);
  expect(mocks.updateSettings.mock.calls[0]?.[0]).toMatchObject({
    environmentId,
    input: {
      patch: {
        haloModelPresetChange: {
          op: "add",
          preset: { selection: { instanceId, model: "alpha" } },
        },
      },
    },
  });
  await expect.poll(() => mocks.addToast.mock.calls.length).toBe(1);
  expect(mocks.addToast.mock.calls[0]?.[0]).toMatchObject({
    type: "warning",
    title: "Setting not saved",
    description: "Update older servers to save this setting.",
  });
  await expect.element(screen.getByText("No presets yet")).toBeVisible();
});

it("seeds default reasoning when adding a preset and omits standard traits from its display", async () => {
  mocks.updateSettings.mockReset().mockImplementation(async ({ input }) => ({
    _tag: "Success",
    value: { haloModelPresets: [input.patch.haloModelPresetChange.preset] },
  }));
  mocks.addToast.mockReset();

  await using _screen = await render(<ModelPresetsSettings environmentId={environmentId} />);
  await page.getByRole("button", { name: "Add preset: Choose model" }).click();
  await page.getByRole("option", { name: /Beta/ }).click();

  await expect.poll(() => mocks.updateSettings.mock.calls.length).toBe(1);
  expect(mocks.updateSettings.mock.calls[0]?.[0]).toMatchObject({
    environmentId,
    input: {
      patch: {
        haloModelPresetChange: {
          op: "add",
          preset: {
            selection: {
              instanceId,
              model: "beta",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
      },
    },
  });
  await expect.element(page.getByRole("button", { name: "High", exact: true })).toBeVisible();
});
