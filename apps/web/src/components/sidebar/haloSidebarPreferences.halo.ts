// How the sidebar is organized and which groups are open, remembered per browser.
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { HaloSidebarOrganization } from "./haloSidebarOrganization.halo";

export const HALO_SIDEBAR_STORAGE_KEY = "halo.sidebar.v1";
const MAX_REMEMBERED_KEYS = 200;

const Preferences = Schema.Struct({
  organization: Schema.optionalKey(Schema.Literals(["priority", "project", "chronological"])),
  collapsedSections: Schema.optionalKey(Schema.Array(Schema.String)),
  expandedProjects: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Preferences = typeof Preferences.Type;

const NO_PREFERENCES: Preferences = {};
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

/** Adds or removes `key`, keeping only the most recent keys. */
function toggleRememberedKey(list: ReadonlyArray<string> | undefined, key: string) {
  const current = list ?? [];
  const next = current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key];
  return next.slice(-MAX_REMEMBERED_KEYS);
}

export function useHaloSidebarPreferences() {
  const [stored, setStored] = useLocalStorage(
    HALO_SIDEBAR_STORAGE_KEY,
    NO_PREFERENCES,
    Preferences,
  );
  const organization: HaloSidebarOrganization = stored.organization ?? "project";
  const collapsedSections =
    stored.collapsedSections && stored.collapsedSections.length > 0
      ? new Set(stored.collapsedSections)
      : EMPTY_STRING_SET;
  const expandedProjects =
    stored.expandedProjects && stored.expandedProjects.length > 0
      ? new Set(stored.expandedProjects)
      : EMPTY_STRING_SET;
  const setOrganization = (next: HaloSidebarOrganization) =>
    setStored((current) => ({ ...current, organization: next }));
  const toggleSection = (key: string) =>
    setStored((current) => ({
      ...current,
      collapsedSections: toggleRememberedKey(current.collapsedSections, key),
    }));
  const toggleProject = (key: string) =>
    setStored((current) => ({
      ...current,
      expandedProjects: toggleRememberedKey(current.expandedProjects, key),
    }));
  return {
    organization,
    collapsedSections,
    expandedProjects,
    setOrganization,
    toggleSection,
    toggleProject,
  };
}
