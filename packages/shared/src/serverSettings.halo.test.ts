import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { HaloModelPreset } from "@t3tools/contracts/haloModelPresets.halo";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { createModelSelection } from "./model.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const preset = (id: string, extra: Partial<HaloModelPreset> = {}): HaloModelPreset => ({
  id,
  selection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-6", [
    { id: "reasoningEffort", value: "high" },
  ]),
  ...extra,
});

const decodePatch = Schema.decodeSync(ServerSettingsPatch);

describe("applyServerSettingsPatch with Halo model presets", () => {
  const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    haloModelPresets: [preset("a", { label: "Deep", isDefault: true }), preset("b")],
  });

  it("replaces the whole list rather than merging it", () => {
    const next = applyServerSettingsPatch(saved, { haloModelPresets: [preset("b")] });

    expect(next.haloModelPresets).toEqual([preset("b")]);
  });

  it("keeps an empty list distinct from nothing saved", () => {
    expect(DEFAULT_SERVER_SETTINGS.haloModelPresets).toBeNull();
    expect(applyServerSettingsPatch(saved, { haloModelPresets: [] }).haloModelPresets).toEqual([]);
  });

  it("leaves the list alone when a patch does not mention it", () => {
    const next = applyServerSettingsPatch(saved, { enableAgentBrowserAccess: false });

    expect(next.haloModelPresets).toEqual(saved.haloModelPresets);
  });

  it("takes a phone's own presets only while the server has none", () => {
    const migrated = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      migrateHaloModelPresets: [preset("phone")],
    });
    expect(migrated.haloModelPresets).toEqual([preset("phone")]);
    expect("migrateHaloModelPresets" in migrated).toBe(false);

    // A list another device saved first, even an emptied one, wins over a late migration.
    for (const current of [saved, applyServerSettingsPatch(saved, { haloModelPresets: [] })]) {
      const next = applyServerSettingsPatch(current, {
        migrateHaloModelPresets: [preset("phone")],
      });
      expect(next.haloModelPresets).toEqual(current.haloModelPresets);
    }
  });

  it("decodes over the wire", () => {
    const patch = decodePatch({
      haloModelPresets: [preset("a")],
      haloModelPresetChange: { op: "update", id: "a", label: "Renamed" },
    });

    expect(patch.haloModelPresets).toEqual([preset("a")]);
    expect(patch.haloModelPresetChange).toEqual({ op: "update", id: "a", label: "Renamed" });
  });

  it("applies atomic preset changes without clobbering concurrent device edits", () => {
    const afterDesktopAdd = applyServerSettingsPatch(
      applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { haloModelPresets: [preset("a")] }),
      { haloModelPresetChange: { op: "add", preset: preset("b") } },
    );
    const afterPhoneRename = applyServerSettingsPatch(afterDesktopAdd, {
      haloModelPresetChange: { op: "update", id: "a", label: "Deep" },
    });

    expect(afterPhoneRename.haloModelPresets).toEqual([
      preset("a", { label: "Deep" }),
      preset("b"),
    ]);
    expect("haloModelPresetChange" in afterPhoneRename).toBe(false);
  });

  it("seeds migration before applying a preset change only while nothing is saved", () => {
    const seeded = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      migrateHaloModelPresets: [preset("phone")],
      haloModelPresetChange: { op: "add", preset: preset("extra") },
    });
    expect(seeded.haloModelPresets).toEqual([preset("phone"), preset("extra")]);

    // When desktop already saved `[a, b]`, a late phone migration + add preserves `[a, b]` and adds `extra`.
    const preserved = applyServerSettingsPatch(saved, {
      migrateHaloModelPresets: [preset("phone")],
      haloModelPresetChange: { op: "add", preset: preset("extra") },
    });
    expect(preserved.haloModelPresets).toEqual([...saved.haloModelPresets!, preset("extra")]);
  });
});

it("keeps automation notifications opt-in across settings updates", () => {
  expect(DEFAULT_SERVER_SETTINGS.haloAutomationNotifications).toBe(false);
  const enabled = applyServerSettingsPatch(
    DEFAULT_SERVER_SETTINGS,
    decodePatch({ haloAutomationNotifications: true }),
  );
  expect(
    applyServerSettingsPatch(enabled, { environmentName: "Mac" }).haloAutomationNotifications,
  ).toBe(true);
  expect(
    applyServerSettingsPatch(enabled, decodePatch({ haloAutomationNotifications: false }))
      .haloAutomationNotifications,
  ).toBe(false);
});

it("keeps alerts to finished or waiting chats until turned off", () => {
  expect(DEFAULT_SERVER_SETTINGS.haloNotifyOnlyWhenDone).toBe(true);
  const disabled = applyServerSettingsPatch(
    DEFAULT_SERVER_SETTINGS,
    decodePatch({ haloNotifyOnlyWhenDone: false }),
  );
  expect(disabled.haloNotifyOnlyWhenDone).toBe(false);
  expect(
    applyServerSettingsPatch(disabled, { environmentName: "Mac" }).haloNotifyOnlyWhenDone,
  ).toBe(false);
});
