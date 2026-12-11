import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  HALO_MAX_MODEL_PRESETS,
  type HaloModelPreset,
  type ModelSelection,
  sanitizeHaloModelPresets,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, StarIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { haloPresetModels, resolveModelPreset } from "../chat/modelPresets.halo";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";

const withDefault = (preset: HaloModelPreset, isDefault: boolean): HaloModelPreset => {
  const { isDefault: _, ...rest } = preset;
  return isDefault ? { ...rest, isDefault } : rest;
};

/** The presets of one environment, which the composer's rail and the phone both read. */
export function ModelPresetsSettings({
  environmentId,
  disabled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providers = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.providers,
  );
  const entries = providerInstanceEntriesFor(providers ?? [], settings, null);
  const modelOptions = getCustomModelOptionsByInstance(settings, providers ?? []);
  const models = haloPresetModels(entries, modelOptions);

  // A write comes back with the next config, so show it until then and build further edits on it.
  const stored = settings.haloModelPresets;
  const [written, setWritten] = useState<{
    readonly base: typeof stored;
    readonly value: ReadonlyArray<HaloModelPreset>;
  } | null>(null);
  const presets =
    written !== null && written.base === stored ? written.value : sanitizeHaloModelPresets(stored);

  const save = (next: ReadonlyArray<HaloModelPreset>) => {
    const entry = { base: stored, value: next };
    setWritten(entry);
    // A later edit owns `written` by now; an earlier failure must not wipe it.
    updateSettings(
      { haloModelPresets: next },
      { onFailed: () => setWritten((current) => (current === entry ? null : current)) },
    );
  };
  const replace = (id: string, change: (preset: HaloModelPreset) => HaloModelPreset) =>
    save(presets.map((preset) => (preset.id === id ? change(preset) : preset)));
  const setSelection = (id: string, selection: ModelSelection) =>
    replace(id, (preset) => ({ ...preset, selection }));
  const move = (index: number, step: -1 | 1) => {
    const next = [...presets];
    const [preset] = next.splice(index, 1);
    next.splice(index + step, 0, preset!);
    save(next);
  };

  const firstEntry = entries.find((entry) => entry.enabled);

  return (
    <SettingsSection
      id="model-presets"
      title={gt`Model presets`}
      description={gt`Switch between these from the composer’s model button. The mobile app shows the same list.`}
    >
      {presets.length === 0 ? (
        <SettingsRow
          title={gt`No presets yet`}
          description={gt`The composer suggests models until you add one.`}
        />
      ) : null}
      {presets.map((preset, index) => {
        const { selection } = preset;
        const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
        const name =
          models.find(
            (model) => model.instanceId === selection.instanceId && model.model === selection.model,
          )?.name ?? selection.model;
        return (
          <SettingsRow
            key={preset.id}
            title={
              <DraftInput
                size="sm"
                aria-label={gt`Preset name`}
                placeholder={name}
                maxLength={40}
                disabled={disabled}
                value={preset.label ?? ""}
                onCommit={(value) => {
                  const label = value.trim();
                  if (label === (preset.label ?? "")) return;
                  replace(preset.id, ({ label: _, ...rest }) =>
                    label ? { ...rest, label } : rest,
                  );
                }}
              />
            }
            status={resolveModelPreset(selection, models) ? undefined : gt`Unavailable`}
            control={
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={modelOptions}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  disabled={disabled}
                  onInstanceModelChange={(instanceId, model) =>
                    setSelection(preset.id, { instanceId, model })
                  }
                />
                {entry && !disabled ? (
                  <TraitsPicker
                    provider={entry.driverKind}
                    models={entry.models}
                    model={selection.model}
                    modelOptions={selection.options ?? []}
                    allowPromptInjectedEffort={false}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(options) =>
                      setSelection(
                        preset.id,
                        createModelSelection(selection.instanceId, selection.model, options),
                      )
                    }
                  />
                ) : null}
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Default for new chats`}
                      aria-pressed={preset.isDefault === true}
                      disabled={disabled}
                      onClick={() =>
                        save(
                          presets.map((candidate) =>
                            withDefault(candidate, candidate.id === preset.id && !preset.isDefault),
                          ),
                        )
                      }
                    >
                      <StarIcon className={cn(preset.isDefault && "fill-current")} />
                    </Button>
                  }
                  label={gt`Default for new chats`}
                />
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Move up`}
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Move down`}
                  disabled={disabled || index === presets.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={gt`Remove preset`}
                  disabled={disabled}
                  onClick={() => save(presets.filter((candidate) => candidate.id !== preset.id))}
                >
                  <Trash2Icon />
                </Button>
              </div>
            }
          />
        );
      })}
      {presets.length < HALO_MAX_MODEL_PRESETS && firstEntry ? (
        <SettingsRow
          title={gt`Add preset`}
          control={
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={firstEntry.instanceId}
              model=""
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerLabel={gt`Choose model`}
              triggerAriaLabel={gt`Add preset`}
              disabled={disabled}
              onInstanceModelChange={(instanceId, model) =>
                save([...presets, { id: randomUUID(), selection: { instanceId, model } }])
              }
            />
          }
        />
      ) : null}
    </SettingsSection>
  );
}
