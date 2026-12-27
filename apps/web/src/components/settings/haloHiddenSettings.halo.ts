import { hasCloudPublicConfig } from "~/cloud/publicConfig";

/** Settings that have no effect under Halo's mobile-style sidebar (`HALO_SIDEBAR`). */
const HALO_SIDEBAR_HIDDEN_SETTING_IDS: ReadonlySet<string> = new Set([
  "working-shelf",
  "boring-sidebar",
  "boring-sidebar-multiline",
  "thread-groups",
  "thread-group-tint",
]);

/** Official T3 Code rows that do not apply to Halo builds. */
const HALO_ALWAYS_HIDDEN_SETTING_IDS: ReadonlySet<string> = new Set([
  "mobile-app",
  // Halo keeps every reply on screen (haloTurnFolds.halo.ts), so there is nothing to fold.
  "fold-background-updates",
]);

/** T3 Connect rows hidden whenever Connect/relay is not configured. */
const HALO_CLOUD_ONLY_SETTING_IDS: ReadonlySet<string> = new Set([
  "guest-links",
  "shared-threads",
  "connect-device-approval",
]);

export interface HaloSettingVisibilityOptions {
  readonly haloSidebar?: boolean;
  readonly hasCloudConfig?: boolean;
}

/** Single source of truth for filtering dead `HALO_SIDEBAR` and T3 Connect settings rows. */
export function isHaloHiddenSettingId(id: string, options?: HaloSettingVisibilityOptions): boolean {
  const haloSidebar = options?.haloSidebar ?? true;
  const hasCloudConfig = options?.hasCloudConfig ?? hasCloudPublicConfig();
  if (HALO_ALWAYS_HIDDEN_SETTING_IDS.has(id)) return true;
  if (haloSidebar && HALO_SIDEBAR_HIDDEN_SETTING_IDS.has(id)) return true;
  if (!hasCloudConfig && HALO_CLOUD_ONLY_SETTING_IDS.has(id)) return true;
  return false;
}

export function isHaloSettingVisible(id: string, options?: HaloSettingVisibilityOptions): boolean {
  return !isHaloHiddenSettingId(id, options);
}

export function filterHaloVisibleSettingsSearchItems<T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  options?: HaloSettingVisibilityOptions,
): ReadonlyArray<T> {
  return items.filter((item) => isHaloSettingVisible(item.id, options));
}
