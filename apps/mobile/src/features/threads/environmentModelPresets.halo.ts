import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  applyHaloModelPresetChange,
  sanitizeHaloModelPresets,
  type HaloModelPreset,
  type HaloModelPresetChange,
} from "@t3tools/contracts/haloModelPresets.halo";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { m } from "../../i18n/haloMessages.halo";
import { msg } from "gt-react-native";
import type { ModelPreset } from "../../lib/modelPresets";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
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

// One attempt per connection: the server takes a migration only while it has no list, and
// servers that predate presets drop it, so a retry waits for the next connection.
const attemptedMigrationGenerations = new Map<EnvironmentId, number>();

export function useEnvironmentModelPresets(environmentId: EnvironmentId | null) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const connection = useEnvironmentQuery(
    environmentId ? environmentCatalog.stateAtom(environmentId) : null,
  ).data;
  const connectionGeneration = connection?.phase === "connected" ? connection.generation : null;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const writtenHere = useAtomValue(writtenAtom, (map) =>
    environmentId === null ? undefined : map.get(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const stored = serverConfig?.settings.haloModelPresets ?? null;
  const serverValue = effectiveServerValue(stored, writtenHere);
  const loaded = AsyncResult.isSuccess(preferences);
  const localPresets = loaded ? preferences.value.modelPresets : undefined;
  /** Undefined while neither the server nor this phone has answered. */
  const presets =
    environmentId === null || (serverValue === null && !loaded)
      ? undefined
      : resolveEnvironmentModelPresets(serverValue, localPresets, environmentId);

  const needsMigration =
    connectionGeneration !== null &&
    canWriteSettings &&
    serverConfig !== null &&
    stored === null &&
    localPresets?.some((preset) => preset.environmentId === environmentId) === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies this phone's presets to a connected server that has none
  useEffect(() => {
    if (
      !needsMigration ||
      environmentId === null ||
      connectionGeneration === null ||
      attemptedMigrationGenerations.get(environmentId) === connectionGeneration
    )
      return;
    attemptedMigrationGenerations.set(environmentId, connectionGeneration);
    const current = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(current)) return;
    void updateSettings({
      environmentId,
      input: {
        patch: {
          migrateHaloModelPresets: presetsForServer(
            resolveEnvironmentModelPresets(null, current.value.modelPresets, environmentId),
          ),
        },
      },
    }).catch(() => undefined);
  }, [needsMigration, environmentId, connectionGeneration, updateSettings]);

  /** Applies one per-ID preset change so quick and cross-device edits compose. */
  const update = async (change: HaloModelPresetChange) => {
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
    const currentForServer = presetsForServer(current);
    const value = applyHaloModelPresetChange(currentForServer, change);
    const next = value.map((preset) => ({ ...preset, environmentId }));
    const entry: Written = { base: latest, value };
    const map = new Map(appAtomRegistry.get(writtenAtom));
    map.set(environmentId, entry);
    appAtomRegistry.set(writtenAtom, map);
    // A later edit owns the entry by now; an earlier failure must not wipe it.
    const clearWritten = () => {
      const currentMap = new Map(appAtomRegistry.get(writtenAtom));
      if (currentMap.get(environmentId) !== entry) return;
      currentMap.delete(environmentId);
      appAtomRegistry.set(writtenAtom, currentMap);
    };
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
      input: {
        patch: {
          ...(latest === null && currentForServer.length > 0
            ? { migrateHaloModelPresets: currentForServer }
            : {}),
          haloModelPresetChange: change,
        },
      },
    });
    await savedLocally;
    if (result._tag === "Failure") {
      clearWritten();
      if (latest === null || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not save settings")),
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    const acknowledged = result.value?.haloModelPresets ?? null;
    if (acknowledged === null) {
      clearWritten();
      return;
    }
    const currentMap = new Map(appAtomRegistry.get(writtenAtom));
    if (currentMap.get(environmentId) === entry) {
      currentMap.set(environmentId, { base: latest, value: acknowledged });
      appAtomRegistry.set(writtenAtom, currentMap);
    }
  };

  return {
    ready: loaded && !preferences.waiting && serverConfig !== null,
    /** Whether the environment holds the list, so saving needs settings access there. */
    synced: stored !== null,
    presets,
    update,
  };
}
