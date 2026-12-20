import type { SettingsPath } from "./settingsSearch";

/**
 * Low-signal or specialized settings pages trimmed from the static sidebar nav on Halo
 * (mirroring mobile's `haloSettingsSections.ts`). Every setting on these pages remains
 * indexed and directly reachable via Settings Search.
 */
const HALO_TRIMMED_SETTINGS_NAV_PATHS: ReadonlySet<SettingsPath> = new Set([
  "/settings/diffs",
  "/settings/snap-shot",
  "/settings/devices",
  "/settings/maintenance",
  "/settings/archived",
]);

export interface SettingsNavGroupShape {
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<SettingsPath>;
}

/**
 * Trims low-signal sections from the Settings sidebar nav while keeping the currently
 * visited path visible if the user jumped there from Settings Search or a direct link.
 */
export function filterHaloSettingsNavGroups<G extends SettingsNavGroupShape>(
  groups: ReadonlyArray<G>,
  activePath: string,
): G[] {
  return groups
    .map((group) => ({
      ...group,
      paths: group.paths.filter(
        (path) => !HALO_TRIMMED_SETTINGS_NAV_PATHS.has(path) || path === activePath,
      ),
    }))
    .filter((group) => group.paths.length > 0);
}
