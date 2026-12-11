import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";

export const HALO_MAX_MODEL_PRESETS = 7;

/** A saved model pick. It lives in an environment's server settings, so every client shares it. */
export const HaloModelPreset = Schema.Struct({
  id: Schema.NonEmptyString,
  selection: ModelSelection,
  label: Schema.optionalKey(Schema.String),
  isDefault: Schema.optionalKey(Schema.Boolean),
});
export type HaloModelPreset = typeof HaloModelPreset.Type;

/** An atomic preset edit applied by ID under the server's settings write lock. */
export const HaloModelPresetChange = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add"),
    preset: HaloModelPreset,
  }),
  Schema.Struct({
    op: Schema.Literal("update"),
    id: Schema.NonEmptyString,
    selection: Schema.optionalKey(ModelSelection),
    label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    op: Schema.Literal("remove"),
    id: Schema.NonEmptyString,
  }),
  Schema.Struct({
    op: Schema.Literal("setDefault"),
    id: Schema.NonEmptyString,
    isDefault: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("move"),
    id: Schema.NonEmptyString,
    step: Schema.Literals([-1, 1]),
  }),
  Schema.Struct({
    op: Schema.Literal("reorder"),
    ids: Schema.Array(Schema.NonEmptyString),
  }),
]);
export type HaloModelPresetChange = typeof HaloModelPresetChange.Type;

const decodePreset = Schema.decodeUnknownOption(HaloModelPreset);

const withLabel = (preset: HaloModelPreset, label: string | null): HaloModelPreset => {
  const { label: _, ...rest } = preset;
  const trimmed = label?.trim();
  return trimmed ? { ...rest, label: trimmed } : rest;
};

const withDefault = (preset: HaloModelPreset, isDefault: boolean): HaloModelPreset => {
  const { isDefault: _, ...rest } = preset;
  return isDefault ? { ...rest, isDefault: true } : rest;
};

/** Drops entries that don't decode, blank or repeated ids and extras; one default survives. */
export function sanitizeHaloModelPresets(value: unknown): HaloModelPreset[] {
  if (!Array.isArray(value)) return [];
  const presets: HaloModelPreset[] = [];
  const ids = new Set<string>();
  let hasDefault = false;
  for (const entry of value) {
    if (presets.length >= HALO_MAX_MODEL_PRESETS) break;
    const decoded = Option.getOrNull(decodePreset(entry));
    if (decoded === null || !decoded.id.trim() || ids.has(decoded.id)) continue;
    ids.add(decoded.id);
    const { isDefault, ...preset } = decoded;
    presets.push(isDefault && !hasDefault ? { ...preset, isDefault: true } : preset);
    hasDefault ||= isDefault === true;
  }
  return presets;
}

/** Applies one per-ID preset edit so concurrent edits from different devices compose. */
export function applyHaloModelPresetChange(
  saved: ReadonlyArray<HaloModelPreset> | null,
  change: HaloModelPresetChange,
): HaloModelPreset[] {
  const list = sanitizeHaloModelPresets(saved ?? []);
  switch (change.op) {
    case "add": {
      if (list.length >= HALO_MAX_MODEL_PRESETS) return list;
      const candidate =
        change.preset.label === undefined
          ? change.preset
          : withLabel(change.preset, change.preset.label);
      return sanitizeHaloModelPresets([...list, candidate]);
    }
    case "update":
      return sanitizeHaloModelPresets(
        list.map((entry) => {
          if (entry.id !== change.id) return entry;
          const withSelection =
            change.selection === undefined ? entry : { ...entry, selection: change.selection };
          return change.label === undefined
            ? withSelection
            : withLabel(withSelection, change.label);
        }),
      );
    case "remove":
      return list.filter((entry) => entry.id !== change.id);
    case "setDefault":
      if (change.isDefault) {
        if (!list.some((entry) => entry.id === change.id)) return list;
        return list.map((entry) => withDefault(entry, entry.id === change.id));
      }
      return list.map((entry) => (entry.id === change.id ? withDefault(entry, false) : entry));
    case "move": {
      const from = list.findIndex((entry) => entry.id === change.id);
      const to = from + change.step;
      if (from < 0 || to < 0 || to >= list.length) return list;
      const next = [...list];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      return next;
    }
    case "reorder": {
      const byId = new Map(list.map((entry) => [entry.id, entry] as const));
      const seen = new Set<string>();
      const ordered: HaloModelPreset[] = [];
      for (const id of change.ids) {
        const entry = byId.get(id);
        if (entry === undefined || seen.has(id)) continue;
        seen.add(id);
        ordered.push(entry);
      }
      for (const entry of list) {
        if (!seen.has(entry.id)) ordered.push(entry);
      }
      return ordered;
    }
  }
}

/**
 * A client's own presets, applied under the settings write lock only while the server has none,
 * so a list another device saved first always wins.
 */
export function haloModelPresetMigration(
  saved: ReadonlyArray<HaloModelPreset> | null,
  migrate: ReadonlyArray<HaloModelPreset> | undefined,
): { readonly haloModelPresets?: ReadonlyArray<HaloModelPreset> } {
  return migrate !== undefined && saved === null
    ? { haloModelPresets: sanitizeHaloModelPresets(migrate) }
    : {};
}

/** Applies migration (only while empty) and/or a per-ID edit under the settings write lock. */
export function applyHaloModelPresetPatch(
  saved: ReadonlyArray<HaloModelPreset> | null,
  patch: {
    readonly migrate?: ReadonlyArray<HaloModelPreset> | undefined;
    readonly change?: HaloModelPresetChange | undefined;
  },
): { readonly haloModelPresets?: ReadonlyArray<HaloModelPreset> } {
  const migrated = haloModelPresetMigration(saved, patch.migrate);
  const base = migrated.haloModelPresets ?? saved;
  if (patch.change !== undefined) {
    return { haloModelPresets: applyHaloModelPresetChange(base, patch.change) };
  }
  return migrated;
}
