import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  ServerSettingsPatch,
  type HaloModelPreset,
} from "@t3tools/contracts";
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

  it("decodes over the wire", () => {
    const patch = decodePatch({ haloModelPresets: [preset("a")] });

    expect(patch.haloModelPresets).toEqual([preset("a")]);
  });
});
