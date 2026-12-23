import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import type { HaloModelPreset } from "@t3tools/contracts/haloModelPresets.halo";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { resolveHaloDefaultModelSelection } from "./defaultModelPreset.halo";
import {
  currentHaloPresetStop,
  defaultModelPresetSelection,
  describeModelPresetOptions,
  haloModelAccentColor,
  haloModelBrandDiffersFromProvider,
  haloPresetModels,
  haloPresetStops,
  modelBrand,
  modelSupportsPresetRuntime,
  resolveModelPreset,
  suggestedModelPresets,
} from "./modelPresets.halo";

const codex = ProviderInstanceId.make("codex");

const effort = {
  type: "select",
  id: "reasoningEffort",
  label: "Reasoning",
  options: [
    { id: "low", label: "Low" },
    { id: "high", label: "High", isDefault: true },
  ],
} as const;

function provider(
  overrides: Partial<ServerProvider> & { readonly instanceId?: ProviderInstanceId } = {},
): ServerProvider {
  return {
    instanceId: codex,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5",
        name: "GPT-5",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [effort] },
      },
      { slug: "gpt-mini", name: "GPT Mini", isCustom: false, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const selection = (model: string, effortValue?: string): ModelSelection =>
  createModelSelection(
    codex,
    model,
    effortValue ? [{ id: "reasoningEffort", value: effortValue }] : undefined,
  );

const modelsOf = (providers: ReadonlyArray<ServerProvider>) =>
  haloPresetModels(deriveProviderInstanceEntries(providers));

const preset = (
  id: string,
  value: ModelSelection,
  extra: Partial<HaloModelPreset> = {},
): HaloModelPreset => ({ id, selection: value, ...extra });

describe("resolveModelPreset", () => {
  const models = modelsOf([provider()]);

  it("resolves a saved effort the model offers", () => {
    expect(resolveModelPreset(selection("gpt-5", "low"), models)?.model).toBe("gpt-5");
  });

  it("rejects a missing model or an effort the model no longer offers", () => {
    expect(resolveModelPreset(selection("gone"), models)).toBeNull();
    expect(resolveModelPreset(selection("gpt-5", "extreme"), models)).toBeNull();
    expect(resolveModelPreset(selection("gpt-mini", "low"), models)).toBeNull();
  });
});

describe("haloPresetStops", () => {
  const stops = (providers: ReadonlyArray<ServerProvider>, runtimeMode = "full-access" as const) =>
    haloPresetStops({
      presets: [
        preset("a", selection("gpt-5", "low"), { label: "Quick" }),
        preset("b", selection("gone")),
      ],
      models: modelsOf(providers),
      runtimeMode,
    });

  it("names each stop and marks a missing model unavailable", () => {
    expect(stops([provider()])).toMatchObject([
      { id: "a", label: "Quick", effort: "Low", available: true },
      { id: "b", label: "gone", effort: "", available: false },
    ]);
  });

  it("is unavailable when the provider can't run the composer's permission mode", () => {
    expect(stops([provider({ supportedRuntimeModes: ["approval-required"] })])[0]?.available).toBe(
      false,
    );
  });

  it("is unavailable while the provider is disabled", () => {
    expect(stops([provider({ enabled: false })])[0]?.available).toBe(false);
  });

  it("finds the stop matching the composer, counting an unset effort as the model's default", () => {
    const models = modelsOf([provider()]);
    const list = haloPresetStops({
      presets: [
        preset("low", selection("gpt-5", "low")),
        preset("high", selection("gpt-5", "high")),
      ],
      models,
      runtimeMode: "full-access",
    });
    expect(currentHaloPresetStop(list, models, selection("gpt-5"))).toBe("high");
    expect(currentHaloPresetStop(list, models, selection("gpt-mini"))).toBeUndefined();
  });
  it("prefers the default stop when two stops resolve to the same model and options", () => {
    const models = modelsOf([provider()]);
    const list = haloPresetStops({
      presets: [
        preset("first", selection("gpt-5", "high")),
        preset("second", selection("gpt-5"), { isDefault: true }),
      ],
      models,
      runtimeMode: "full-access",
    });
    expect(currentHaloPresetStop(list, models, selection("gpt-5", "high"))).toBe("second");
  });

  it("includes non-default non-reasoning traits in stop effort and omits Standard/Normal", () => {
    const fastProvider = provider({
      models: [
        {
          slug: "gpt-5",
          name: "GPT-5",
          isCustom: false,
          isDefault: true,
          capabilities: {
            optionDescriptors: [
              effort,
              { type: "boolean", id: "fastMode", label: "Fast Mode" },
              {
                type: "select",
                id: "serviceTier",
                label: "Speed",
                options: [
                  { id: "standard", label: "Standard", isDefault: true },
                  { id: "fast", label: "Fast" },
                ],
              },
              {
                type: "select",
                id: "contextWindow",
                label: "Context",
                options: [
                  { id: "200k", label: "200K", isDefault: true },
                  { id: "1m", label: "1M" },
                ],
              },
            ],
          },
        },
      ],
    });
    const models = modelsOf([fastProvider]);
    const model = models[0]!;
    expect(
      describeModelPresetOptions(
        model,
        createModelSelection(codex, "gpt-5", [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: false },
          { id: "serviceTier", value: "standard" },
        ]),
      ),
    ).toBe("High");
    expect(
      describeModelPresetOptions(
        model,
        createModelSelection(codex, "gpt-5", [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
          { id: "contextWindow", value: "1m" },
        ]),
      ),
    ).toBe("High · Fast · 1M");
  });
});

describe("suggestedModelPresets", () => {
  it("starts with the current model, then another effort, then the other models", () => {
    expect(
      suggestedModelPresets(selection("gpt-5", "high"), modelsOf([provider()])).map(
        (item) => item.selection,
      ),
    ).toEqual([selection("gpt-5", "high"), selection("gpt-5", "low"), selection("gpt-mini")]);
  });

  it("drops models whose provider does not support the active runtime mode when filtered first", () => {
    const restricted = provider({
      instanceId: ProviderInstanceId.make("codex-restricted"),
      supportedRuntimeModes: ["approval-required"],
      models: [{ slug: "gpt-locked", name: "GPT Locked", isCustom: false, capabilities: {} }],
    });
    const filtered = modelsOf([provider(), restricted]).filter((model) =>
      modelSupportsPresetRuntime(model, "full-access"),
    );
    expect(
      suggestedModelPresets(selection("gpt-5", "high"), filtered).map(
        (item) => item.selection.model,
      ),
    ).not.toContain("gpt-locked");
  });
});

describe("defaultModelPresetSelection", () => {
  it("seeds the default reasoning option when creating or switching to a reasoning model", () => {
    const models = modelsOf([provider()]);
    expect(defaultModelPresetSelection(codex, "gpt-5", models)).toEqual(selection("gpt-5", "high"));
    expect(defaultModelPresetSelection(codex, "gpt-mini", models)).toEqual(selection("gpt-mini"));
  });
});

describe("modelBrand", () => {
  it("prefers the model's family over the provider that serves it", () => {
    expect(modelBrand("gpt-5", "cursor")).toBe("openai");
    expect(modelBrand("auto", "claudeAgent")).toBe("anthropic");
  });

  it("detects when a model brand differs from its hosting provider and preserves custom accents", () => {
    expect(haloModelBrandDiffersFromProvider("gpt-5", "cursor")).toBe(true);
    expect(haloModelBrandDiffersFromProvider("claude-opus-4", "antigravity")).toBe(true);
    expect(haloModelBrandDiffersFromProvider("gemini-2.5-pro", "antigravity")).toBe(true);
    expect(haloModelBrandDiffersFromProvider("gpt-5", "codex")).toBe(false);
    expect(haloModelBrandDiffersFromProvider("claude-opus-4", "claudeAgent")).toBe(false);
    expect(haloModelAccentColor("deepseek-r1", "opencode", "#ff00aa")).toBe("#ff00aa");
  });
});

describe("resolveHaloDefaultModelSelection", () => {
  const environmentDefault = selection("gpt-mini");
  const resolve = (settings: Partial<ServerSettings>, projectDefault?: ModelSelection) => {
    const server: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: environmentDefault,
      haloModelPresets: [preset("a", selection("gpt-5", "low"), { isDefault: true })],
      ...settings,
    };
    const project = projectDefault ? { defaultModelSelection: projectDefault } : undefined;
    return resolveHaloDefaultModelSelection({
      settings: server,
      projectSettings: resolveProjectSettings(
        { ...server, projectSettingsFolded: false },
        null,
        project,
      ),
      providers: [provider()],
      projectId: null,
    });
  };

  it("prefers the default preset over the environment's default model", () => {
    expect(resolve({})).toEqual(selection("gpt-5", "low"));
  });

  it("keeps a project's own default model", () => {
    expect(resolve({}, selection("gpt-5", "high"))).toEqual(selection("gpt-5", "high"));
  });

  it("falls back when no preset is the default or the default one stopped working", () => {
    expect(resolve({ haloModelPresets: null })).toEqual(environmentDefault);
    expect(resolve({ haloModelPresets: [preset("a", selection("gpt-5"))] })).toEqual(
      environmentDefault,
    );
    expect(
      resolve({ haloModelPresets: [preset("a", selection("gone"), { isDefault: true })] }),
    ).toEqual(environmentDefault);
  });
});
