import {
  DEFAULT_SERVER_SETTINGS,
  type HaloModelPreset,
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { resolveHaloDefaultModelSelection } from "./defaultModelPreset.halo";
import {
  currentHaloPresetStop,
  haloPresetModels,
  haloPresetStops,
  modelBrand,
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
});

describe("suggestedModelPresets", () => {
  it("starts with the current model, then another effort, then the other models", () => {
    expect(
      suggestedModelPresets(selection("gpt-5", "high"), modelsOf([provider()])).map(
        (item) => item.selection,
      ),
    ).toEqual([selection("gpt-5", "high"), selection("gpt-5", "low"), selection("gpt-mini")]);
  });
});

describe("modelBrand", () => {
  it("prefers the model's family over the provider that serves it", () => {
    expect(modelBrand("gpt-5", "cursor")).toBe("openai");
    expect(modelBrand("auto", "claudeAgent")).toBe("anthropic");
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
