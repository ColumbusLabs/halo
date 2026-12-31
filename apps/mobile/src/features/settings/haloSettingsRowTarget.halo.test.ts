import { describe, expect, it } from "vite-plus/test";

import { haloSelectedSettingsRowTarget } from "./haloSettingsRowTarget.halo";

describe("haloSelectedSettingsRowTarget", () => {
  it.each([
    ["SettingsThreads", "SettingsFollowUp"],
    ["SettingsClientStorage", "SettingsClientStorage"],
    ["SettingsArchive", "SettingsClientStorage"],
    ["SettingsDiagnostics", "SettingsAdvanced"],
    ["SettingsUsage", "SettingsUsage"],
    ["SettingsMacControl", "SettingsMacControl"],
    ["SettingsProvider", "SettingsProviderAccounts"],
  ])("highlights Halo's row for %s", (route, row) => {
    expect(haloSelectedSettingsRowTarget(route)).toBe(row);
  });

  it("highlights nothing without a page", () => {
    expect(haloSelectedSettingsRowTarget(null)).toBeNull();
    expect(haloSelectedSettingsRowTarget("Home")).toBeNull();
  });
});
