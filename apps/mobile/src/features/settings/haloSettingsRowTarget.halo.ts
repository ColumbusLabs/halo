import type { SettingsPageTarget } from "./components/settings-page-targets";
import { selectedSettingsRowTarget, type SettingsPageName } from "./settings-navigation";

/** Pages that Halo's Settings list reaches through a different row than upstream's list does. */
const HALO_SETTINGS_ROW_TARGET: Partial<Record<SettingsPageName, SettingsPageTarget>> = {
  SettingsThreads: "SettingsFollowUp",
  SettingsEnvironmentNewThreads: "SettingsFollowUp",
  SettingsEnvironmentAgentBehavior: "SettingsFollowUp",
  SettingsModel: "SettingsFollowUp",
  SettingsClientStorage: "SettingsClientStorage",
  SettingsArchive: "SettingsClientStorage",
  SettingsDiagnostics: "SettingsAdvanced",
  SettingsLabs: "SettingsAdvanced",
  SettingsEnvironmentMaintenance: "SettingsAdvanced",
  SettingsUsage: "SettingsUsage",
  SettingsUsageAccount: "SettingsUsage",
};

/** The row of Halo's Settings sidebar that owns `routeName`, or `null` when none does. */
export function haloSelectedSettingsRowTarget(routeName: string | null): SettingsPageTarget | null {
  return (
    HALO_SETTINGS_ROW_TARGET[routeName as SettingsPageName] ?? selectedSettingsRowTarget(routeName)
  );
}
