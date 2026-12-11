import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  sanitizeHaloModelPresets,
  type EnvironmentId,
  type HaloModelPreset,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { msg } from "gt-react-native";
import type { ModelPreset } from "../../lib/modelPresets";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** The environment's saved list wins; until it has one, this phone's own presets stand in. */
export function resolveEnvironmentModelPresets(
  serverValue: ReadonlyArray<HaloModelPreset> | null | undefined,
  localPresets: ReadonlyArray<ModelPreset> | undefined,
  environmentId: EnvironmentId,
): ReadonlyArray<ModelPreset> {
  return serverValue
    ? serverValue.map((preset) => ({ ...preset, environmentId }))
    : (localPresets?.filter((preset) => preset.environmentId === environmentId) ?? []);
}

export function presetsForServer(presets: ReadonlyArray<ModelPreset>): HaloModelPreset[] {
  return sanitizeHaloModelPresets(
    presets.map(({ id, selection, label, isDefault }) => ({
      id,
      selection,
      ...(label === undefined ? {} : { label }),
      ...(isDefault === undefined ? {} : { isDefault }),
    })),
  );
}

interface Written {
  /** The server's list when this one was sent; once it changes, the server's copy is newer. */
  readonly base: ReadonlyArray<HaloModelPreset> | null;
  readonly value: ReadonlyArray<HaloModelPreset>;
}

const writtenAtom = Atom.make<ReadonlyMap<EnvironmentId, Written>>(new Map()).pipe(Atom.keepAlive);

const effectiveServerValue = (
  stored: ReadonlyArray<HaloModelPreset> | null,
  written: Written | undefined,
) => (written && written.base === stored ? written.value : stored);

/** Environments this app session has already moved this phone's presets to. */
const migratedEnvironments = new Set<EnvironmentId>();

export function useEnvironmentModelPresets(environmentId: EnvironmentId | null) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  // A cached config can predate another device's save, so only a live one migrates.
  const connected =
    useEnvironmentPresentation(environmentId).presentation?.connection.phase === "connected";
  const written = useAtomValue(writtenAtom);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const stored = serverConfig?.settings.haloModelPresets ?? null;
  const serverValue = effectiveServerValue(
    stored,
    environmentId === null ? undefined : written.get(environmentId),
  );
  const loaded = AsyncResult.isSuccess(preferences);
  const localPresets = loaded ? preferences.value.modelPresets : undefined;
  /** Undefined while neither the server nor this phone has answered. */
  const presets =
    environmentId === null || (serverValue === null && !loaded)
      ? undefined
      : resolveEnvironmentModelPresets(serverValue, localPresets, environmentId);

  const needsMigration =
    connected &&
    serverConfig !== null &&
    stored === null &&
    localPresets?.some((preset) => preset.environmentId === environmentId) === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies this phone's presets to a connected server that has none
  useEffect(() => {
    if (!needsMigration || environmentId === null || migratedEnvironments.has(environmentId))
      return;
    migratedEnvironments.add(environmentId);
    void (async () => {
      try {
        const current = appAtomRegistry.get(mobilePreferencesAtom);
        if (!AsyncResult.isSuccess(current)) return;
        const result = await updateSettings({
          environmentId,
          input: {
            patch: {
              haloModelPresets: presetsForServer(
                resolveEnvironmentModelPresets(null, current.value.modelPresets, environmentId),
              ),
            },
          },
        });
        if (result._tag === "Failure") migratedEnvironments.delete(environmentId);
      } catch {
        migratedEnvironments.delete(environmentId);
      }
    })();
  }, [needsMigration, environmentId, updateSettings]);

  /** Applies `transform` to the latest list, so quick edits compose. */
  const update = async (
    transform: (current: ReadonlyArray<ModelPreset>) => ReadonlyArray<ModelPreset>,
  ) => {
    if (environmentId === null) return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    const local = appAtomRegistry.get(mobilePreferencesAtom);
    if (config === null || !AsyncResult.isSuccess(local)) return;
    const latest = config.settings.haloModelPresets ?? null;
    const current = resolveEnvironmentModelPresets(
      effectiveServerValue(latest, appAtomRegistry.get(writtenAtom).get(environmentId)),
      local.value.modelPresets,
      environmentId,
    );
    const next = transform(current);
    if (next === current) return;
    const value = presetsForServer(next);
    const setWritten = (entry: Written | null) => {
      const map = new Map(appAtomRegistry.get(writtenAtom));
      if (entry) map.set(environmentId, entry);
      else map.delete(environmentId);
      appAtomRegistry.set(writtenAtom, map);
    };
    setWritten({ base: latest, value });
    // Servers without this setting drop the patch, so the phone keeps its own copy until one lands.
    const savedLocally =
      latest === null
        ? runAtomCommand(appAtomRegistry, saveMobilePreferences, {
            transform: (stored) => ({
              modelPresets: [
                ...(stored.modelPresets ?? []).filter(
                  (preset) => preset.environmentId !== environmentId,
                ),
                ...next,
              ],
            }),
          })
        : null;
    const result = await updateSettings({
      environmentId,
      input: { patch: { haloModelPresets: value } },
    });
    await savedLocally;
    if (result._tag !== "Failure") return;
    setWritten(null);
    if (latest === null || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      m(msg("Could not save settings")),
      error instanceof Error ? error.message : String(error),
    );
  };

  return {
    ready: loaded && !preferences.waiting && serverConfig !== null,
    /** Whether the environment holds the list, so saving needs settings access there. */
    synced: stored !== null,
    presets,
    update,
  };
}
