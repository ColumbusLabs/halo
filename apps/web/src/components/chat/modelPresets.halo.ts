import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { HaloModelPreset } from "@t3tools/contracts/haloModelPresets.halo";
import {
  type ModelCapabilities,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  ANTIGRAVITY_DEFAULT_MODEL,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";

import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { offersPresetOptions } from "./defaultModelPreset.halo";
import { isDefaultStandardTraitValue } from "./haloComposerTraits.halo";
import { getTriggerDisplayModelName, type ModelEsque } from "./providerIconUtils";

const SUGGESTED_MODEL_PRESETS = 5;

/** What a preset needs to know about one model of one provider instance. */
export interface HaloPresetModel {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly providerAccentColor?: string | undefined;
  readonly model: string;
  readonly name: string;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly isUnavailable: boolean;
  /** Left out of the model picker. A saved preset still uses it; suggestions skip it. */
  readonly isHidden: boolean;
}

export function haloPresetModels(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  modelOptionsByInstance?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>,
): ReadonlyArray<HaloPresetModel> {
  return entries.flatMap((entry) => {
    const usable = isProviderInstancePickerReady(entry);
    const capabilitiesBySlug = new Map<string, ModelCapabilities | null>();
    for (const candidate of entry.models) {
      if (!capabilitiesBySlug.has(candidate.slug)) {
        capabilitiesBySlug.set(candidate.slug, candidate.capabilities ?? null);
      }
    }
    const model = (option: ModelEsque, isHidden: boolean): HaloPresetModel => ({
      instanceId: entry.instanceId,
      driverKind: entry.driverKind,
      providerAccentColor: entry.accentColor,
      model: option.slug,
      name: getTriggerDisplayModelName(option, entry.driverKind),
      capabilities: capabilitiesBySlug.get(option.slug) ?? null,
      supportedRuntimeModes: entry.snapshot.supportedRuntimeModes,
      isDefault: option.isDefault === true,
      isLegacy: option.isLegacy === true,
      isUnavailable: !usable || option.isUnavailable === true,
      isHidden,
    });
    const listed = modelOptionsByInstance?.get(entry.instanceId);
    const listedSlugs = new Set(listed?.map((option) => option.slug));
    return [
      ...(listed ?? []).map((option) => model(option, false)),
      ...entry.models
        .filter((candidate) => !listedSlugs.has(candidate.slug))
        .map((candidate) => model(candidate, listed !== undefined)),
    ].filter(
      (candidate) =>
        !(entry.driverKind === "antigravity" && candidate.model === ANTIGRAVITY_DEFAULT_MODEL),
    );
  });
}

function descriptorsFor(
  model: HaloPresetModel,
  selection: ModelSelection,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (!model.capabilities) return [];
  return getProviderOptionDescriptors({
    caps: model.capabilities,
    selections: withImplicitFastModeDefault(model.capabilities, selection.options),
  });
}

function reasoningDescriptor(model: HaloPresetModel, selection: ModelSelection) {
  return descriptorsFor(model, selection).find(
    (descriptor) =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" ||
        descriptor.id === "reasoningEffort" ||
        descriptor.id === "effort"),
  );
}

function matchesModel(model: HaloPresetModel, selection: ModelSelection): boolean {
  return model.instanceId === selection.instanceId && model.model === selection.model;
}

function validPresetDescriptors(model: HaloPresetModel, selection: ModelSelection) {
  return offersPresetOptions(model.capabilities, selection.options)
    ? descriptorsFor(model, selection)
    : null;
}

export function resolveModelPreset(
  selection: ModelSelection,
  models: ReadonlyArray<HaloPresetModel>,
): HaloPresetModel | null {
  const model = models.find(
    (candidate) => !candidate.isUnavailable && matchesModel(candidate, selection),
  );
  return model && validPresetDescriptors(model, selection) ? model : null;
}

function presetSelectionKey(
  selection: ModelSelection,
  model?: HaloPresetModel | null,
  reportedSelection?: ModelSelection | null,
): string {
  const descriptors =
    model && matchesModel(model, selection) ? validPresetDescriptors(model, selection) : null;
  const options: ProviderOptionSelection[] = descriptors
    ? descriptors.flatMap((descriptor) => {
        const value = getProviderOptionCurrentValue(descriptor, selection, reportedSelection);
        return value === undefined ? [] : [{ id: descriptor.id, value }];
      })
    : [...(selection.options ?? [])];
  return JSON.stringify([
    selection.instanceId,
    selection.model,
    options
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, value }) => [id, value]),
  ]);
}

function modelPresetEffortChoices(
  model: HaloPresetModel,
  selection: ModelSelection,
): ReadonlyArray<{ readonly label: string; readonly selection: ModelSelection }> {
  const descriptor = reasoningDescriptor(model, selection);
  if (!descriptor || descriptor.type !== "select") return [{ label: "", selection }];
  const choices = descriptor.options.filter(
    (choice) => !descriptor.promptInjectedValues?.includes(choice.id),
  );
  if (choices.length === 0) return [{ label: "", selection }];
  return choices.map((choice) => ({
    label: choice.label,
    selection: {
      ...selection,
      options: [
        ...(selection.options ?? []).filter((item) => item.id !== descriptor.id),
        { id: descriptor.id, value: choice.id },
      ],
    },
  }));
}

function describeModelPresetEffort(
  model: HaloPresetModel,
  selection: ModelSelection,
  reportedSelection?: ModelSelection | null,
): string {
  const descriptor = reasoningDescriptor(model, selection);
  if (!descriptor || descriptor.type !== "select") return "";
  const selected = getProviderOptionCurrentValue(descriptor, selection, reportedSelection);
  return descriptor.options.find((choice) => choice.id === selected)?.label ?? "";
}

/** Effort, then non-default non-reasoning traits (e.g. "High · Fast"), never "Standard"/"Normal". */
export function describeModelPresetOptions(
  model: HaloPresetModel,
  selection: ModelSelection,
  reportedSelection?: ModelSelection | null,
  resolve: MessageResolver = mSource,
): string {
  const effort = describeModelPresetEffort(model, selection, reportedSelection);
  const defaults = descriptorsFor(model, { instanceId: model.instanceId, model: model.model });
  const descriptors = descriptorsFor(model, selection);
  const effortId = reasoningDescriptor(model, selection)?.id;
  const extras = descriptors.flatMap((descriptor) => {
    if (effort && descriptor.id === effortId) return [];
    const value = getProviderOptionCurrentValue(descriptor, selection, reportedSelection);
    if (isDefaultStandardTraitValue(descriptor, value)) return [];
    const base = getProviderOptionCurrentValue(
      defaults.find((candidate) => candidate.id === descriptor.id),
      { instanceId: selection.instanceId, model: selection.model },
    );
    if (value === undefined || value === base) return [];
    if (descriptor.type === "boolean") {
      if (descriptor.id === "fastMode") {
        return value === true ? ["Fast"] : [];
      }
      return [
        value === true ? descriptor.label : resolve(msg`${{ option: descriptor.label }} off`),
      ];
    }
    const label = descriptor.options.find((choice) => choice.id === value)?.label;
    return label ? [label] : [];
  });
  return [effort, ...extras].filter(Boolean).join(" · ");
}

/** Seeds a preset's default reasoning choice when creating or switching models, matching mobile. */
export function defaultModelPresetSelection(
  instanceId: ProviderInstanceId,
  modelSlug: string,
  models: ReadonlyArray<HaloPresetModel>,
): ModelSelection {
  const base: ModelSelection = { instanceId, model: modelSlug };
  const resolved = models.find(
    (candidate) => candidate.instanceId === instanceId && candidate.model === modelSlug,
  );
  if (!resolved) return base;
  const choices = modelPresetEffortChoices(resolved, base);
  const current = describeModelPresetEffort(resolved, base);
  return (choices.find((choice) => choice.label === current) ?? choices[0])?.selection ?? base;
}

export function modelSupportsPresetRuntime(model: HaloPresetModel, mode: RuntimeMode): boolean {
  const modes = model.supportedRuntimeModes;
  return !modes?.length || modes.includes(mode);
}

/** The rail's stops before the user saves any, in the same order the phone suggests them. */
export function suggestedModelPresets(
  current: ModelSelection,
  models: ReadonlyArray<HaloPresetModel>,
): ReadonlyArray<HaloModelPreset> {
  const available = models.filter(
    (model) => !model.isLegacy && !model.isUnavailable && !model.isHidden,
  );
  const selectionOf = (model: HaloPresetModel): ModelSelection => ({
    instanceId: model.instanceId,
    model: model.model,
  });
  const currentModel = resolveModelPreset(current, available);
  const model = currentModel ?? available.find((candidate) => matchesModel(candidate, current));
  const baseSelection = currentModel || !model ? current : selectionOf(model);
  const baseKey = presetSelectionKey(baseSelection, model);
  const alternates = model
    ? modelPresetEffortChoices(model, baseSelection)
        .map((choice) => choice.selection)
        .filter((choice) => presetSelectionKey(choice, model) !== baseKey)
    : [];
  const providerDefaults = new Map<ProviderInstanceId, ModelSelection>();
  for (const option of available) {
    if (option.isDefault || !providerDefaults.has(option.instanceId)) {
      providerDefaults.set(option.instanceId, selectionOf(option));
    }
  }
  const candidates = [
    current,
    ...alternates.slice(0, 1),
    ...providerDefaults.values(),
    ...available.map(selectionOf),
    ...alternates,
  ];
  const presets = new Map<string, HaloModelPreset>();
  for (const selection of candidates) {
    const resolved = resolveModelPreset(selection, available);
    if (!resolved) continue;
    const key = presetSelectionKey(selection, resolved);
    if (!presets.has(key)) {
      presets.set(key, { id: presetSelectionKey(selection), selection });
      if (presets.size === SUGGESTED_MODEL_PRESETS) break;
    }
  }
  return [...presets.values()];
}

export type ModelBrand = "openai" | "anthropic" | "google";

const MODEL_FAMILIES = [
  { pattern: /gemini/, brand: "google", color: "#34a853" },
  { pattern: /claude|opus|sonnet|haiku|fable/, brand: "anthropic", color: "#d97757" },
  { pattern: /gpt|codex|^o\d/, brand: "openai", color: "#3b82f6" },
] as const;
const DRIVER_BRANDS: Record<string, ModelBrand> = { codex: "openai", claudeAgent: "anthropic" };

/** The company behind a model, from its name first so GPT on Cursor still reads as OpenAI. */
export function modelBrand(model: string, driver: string | undefined): ModelBrand | undefined {
  const slug = model.toLowerCase();
  return (
    MODEL_FAMILIES.find((family) => family.pattern.test(slug))?.brand ??
    (driver ? DRIVER_BRANDS[driver] : undefined)
  );
}

export function haloModelBrandDiffersFromProvider(
  model: string,
  driver: string | undefined,
): boolean {
  const brand = modelBrand(model, undefined);
  return brand !== undefined && brand !== modelBrand("", driver);
}

function modelFamilyAccent(model: string, driver: string | undefined): string | undefined {
  const brand = modelBrand(model, driver);
  return MODEL_FAMILIES.find((family) => family.brand === brand)?.color;
}

export function haloModelAccentColor(
  model: string,
  driver: string | undefined,
  providerAccentColor?: string | undefined,
): string | undefined {
  return modelFamilyAccent(model, driver) ?? normalizeProviderAccentColor(providerAccentColor);
}

export interface HaloPresetStop {
  readonly id: string;
  /** The preset's own name, else the model's, else the saved slug when the model is gone. */
  readonly label: string;
  readonly effort: string;
  readonly selection: ModelSelection;
  readonly driverKind: ProviderDriverKind | undefined;
  readonly providerAccentColor?: string | undefined;
  readonly isDefault?: boolean | undefined;
  readonly available: boolean;
}

export function haloPresetStops(input: {
  readonly presets: ReadonlyArray<HaloModelPreset>;
  readonly models: ReadonlyArray<HaloPresetModel>;
  readonly runtimeMode: RuntimeMode;
  readonly resolve?: MessageResolver | undefined;
  /** False for a model the composer can't switch to, for example on another locked provider. */
  readonly canSelect?: (model: HaloPresetModel) => boolean;
}): ReadonlyArray<HaloPresetStop> {
  return input.presets.map((preset) => {
    const { selection } = preset;
    const resolved = resolveModelPreset(selection, input.models);
    const known = resolved ?? input.models.find((model) => matchesModel(model, selection));
    return {
      id: preset.id,
      label: preset.label?.trim() || known?.name || selection.model,
      effort: known ? describeModelPresetOptions(known, selection, undefined, input.resolve) : "",
      selection,
      driverKind: known?.driverKind,
      providerAccentColor: known?.providerAccentColor,
      isDefault: preset.isDefault === true,
      available:
        resolved !== null &&
        modelSupportsPresetRuntime(resolved, input.runtimeMode) &&
        (input.canSelect?.(resolved) ?? true),
    };
  });
}

/** The stop matching what the composer holds now, if any. Prefers the default stop on ties. */
export function currentHaloPresetStop(
  stops: ReadonlyArray<HaloPresetStop>,
  models: ReadonlyArray<HaloPresetModel>,
  current: ModelSelection,
  reportedSelection?: ModelSelection | null,
): string | undefined {
  const model = models.find((candidate) => matchesModel(candidate, current));
  const key = presetSelectionKey(current, model, reportedSelection);
  const matching = stops.filter((stop) => presetSelectionKey(stop.selection, model) === key);
  return (matching.find((stop) => stop.isDefault) ?? matching[0])?.id;
}
