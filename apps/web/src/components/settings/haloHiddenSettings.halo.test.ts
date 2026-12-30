import { describe, expect, it } from "vite-plus/test";

import {
  filterHaloVisibleSettingsSearchItems,
  isHaloHiddenSettingId,
  isHaloSettingVisible,
} from "./haloHiddenSettings.halo";
import {
  filterAvailableSettingsSearchItems,
  movedSettingsPath,
  searchSettings,
} from "./settingsSearch";

describe("haloHiddenSettings", () => {
  it("hides dead HALO_SIDEBAR settings and official T3 Code mobile app row", () => {
    for (const id of [
      "working-shelf",
      "boring-sidebar",
      "boring-sidebar-multiline",
      "thread-groups",
      "mobile-app",
      "fold-background-updates",
    ]) {
      expect(isHaloHiddenSettingId(id, { hasCloudConfig: true })).toBe(true);
      expect(isHaloSettingVisible(id, { hasCloudConfig: true })).toBe(false);
    }

    // Regular settings stay visible.
    expect(isHaloSettingVisible("model-presets", { hasCloudConfig: false })).toBe(true);
    expect(isHaloSettingVisible("appearance", { hasCloudConfig: false })).toBe(true);
  });

  it("gates guest-links and connect-device-approval on cloud public config", () => {
    expect(isHaloSettingVisible("guest-links", { hasCloudConfig: false })).toBe(false);
    expect(isHaloSettingVisible("connect-device-approval", { hasCloudConfig: false })).toBe(false);
    expect(isHaloSettingVisible("guest-links", { hasCloudConfig: true })).toBe(true);
    expect(isHaloSettingVisible("connect-device-approval", { hasCloudConfig: true })).toBe(true);
  });

  it("follows settings that left Labs and never lists the one Halo has no use for", () => {
    expect(movedSettingsPath("/settings/labs", "boring-sidebar")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/labs", "worktree-fast-checkout")).toBe(
      "/settings/worktrees",
    );
    expect(movedSettingsPath("/settings/labs", "")).toBeNull();
    expect(movedSettingsPath("/settings/labs", "guest-links")).toBeNull();
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
      hiddenSettingsVisible: true,
    });
    expect(searchSettings("fold background updates", available)).toEqual([]);
  });

  it("filters dead settings out of settings search and indexes #model-presets under Providers", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: true,
    });
    const ids = new Set(available.map((item) => item.id));
    expect(ids.has("working-shelf")).toBe(false);
    expect(ids.has("boring-sidebar")).toBe(false);
    expect(ids.has("boring-sidebar-multiline")).toBe(false);
    expect(ids.has("thread-groups")).toBe(false);
    expect(ids.has("mobile-app")).toBe(false);
    expect(ids.has("fold-background-updates")).toBe(false);
    expect(ids.has("guest-links")).toBe(false);
    expect(ids.has("shared-threads")).toBe(false);
    expect(ids.has("connect-device-approval")).toBe(false);
    expect(ids.has("model-presets")).toBe(true);

    const presetHits = searchSettings("presets", available);
    expect(
      presetHits.some((item) => item.id === "model-presets" && item.to === "/settings/providers"),
    ).toBe(true);

    const modelHits = searchSettings("models", available);
    expect(modelHits.some((item) => item.id === "model-presets")).toBe(true);

    const filtered = filterHaloVisibleSettingsSearchItems(
      [{ id: "working-shelf" }, { id: "model-presets" }],
      { hasCloudConfig: false },
    );
    expect(filtered).toEqual([{ id: "model-presets" }]);
  });
});
