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

const decodePreset = Schema.decodeUnknownOption(HaloModelPreset);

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
