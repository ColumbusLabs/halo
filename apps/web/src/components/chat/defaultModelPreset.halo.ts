// Kept apart from modelPresets.halo.ts: every new-chat path loads this, so it stays light.
import type { HaloModelPreset } from "@t3tools/contracts/haloModelPresets.halo";
import type { ModelCapabilities, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ResolvedProjectSettings } from "@t3tools/shared/projectSettings";

import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "../../providerInstances";

/** Whether the model still offers every option a preset saved. */
export function offersPresetOptions(
  capabilities: ModelCapabilities | null,
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): boolean {
  const seen = new Set<string>();
  return (options ?? []).every((saved) => {
    const descriptor = capabilities?.optionDescriptors?.find(
      (candidate) => candidate.id === saved.id,
    );
    if (seen.has(saved.id) || !descriptor) return false;
    seen.add(saved.id);
    if (descriptor.type === "boolean") return typeof saved.value === "boolean";
    return (
      typeof saved.value === "string" &&
      descriptor.options.some((choice) => choice.id === saved.value) &&
      !descriptor.promptInjectedValues?.includes(saved.value)
    );
  });
}

/**
 * The model a new chat starts with when the user picked none: a project's own default, else the
 * environment's default preset while it works, else the environment's default model.
 */
export function resolveHaloDefaultModelSelection(input: {
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> & {
    readonly haloModelPresets?: ReadonlyArray<HaloModelPreset> | null | undefined;
  };
  readonly projectSettings: Pick<ResolvedProjectSettings, "settings"> & {
    readonly sources?: ResolvedProjectSettings["sources"] | undefined;
  };
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
}): ModelSelection | null {
  const configured = input.projectSettings.settings.defaultModelSelection ?? null;
  const preset = input.settings.haloModelPresets?.find((candidate) => candidate.isDefault);
  if (!preset || input.projectSettings.sources?.defaultModelSelection === "project") {
    return configured;
  }
  const { selection } = preset;
  const entry = providerInstanceEntriesFor(input.providers, input.settings, input.projectId).find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const model =
    entry && isProviderInstancePickerReady(entry)
      ? entry.models.find((candidate) => candidate.slug === selection.model)
      : undefined;
  const modes = entry?.snapshot.supportedRuntimeModes;
  return model &&
    offersPresetOptions(model.capabilities, selection.options) &&
    (!modes?.length || modes.includes(input.projectSettings.settings.defaultRuntimeMode))
    ? selection
    : configured;
}
