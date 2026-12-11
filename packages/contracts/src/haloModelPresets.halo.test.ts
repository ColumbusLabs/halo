import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { HALO_MAX_MODEL_PRESETS, sanitizeHaloModelPresets } from "./haloModelPresets.halo.ts";
import { ServerSettings } from "./settings.ts";

const selection = { instanceId: "codex", model: "gpt-6" };

describe("sanitizeHaloModelPresets", () => {
  it("drops what cannot be shown and keeps the first default only", () => {
    expect(
      sanitizeHaloModelPresets([
        { id: "a", selection, label: "Fast", environmentId: "local" },
        { id: " ", selection },
        { id: "a", selection },
        { id: "b" },
        { id: "c", selection, isDefault: true },
        { id: "d", selection, isDefault: true },
        { id: "e", selection, isDefault: false },
      ]),
    ).toEqual([
      { id: "a", selection, label: "Fast" },
      { id: "c", selection, isDefault: true },
      { id: "d", selection },
      { id: "e", selection },
    ]);
  });

  it(`keeps at most ${HALO_MAX_MODEL_PRESETS}`, () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ id: `p${index}`, selection }));

    expect(sanitizeHaloModelPresets(many)).toEqual(many.slice(0, HALO_MAX_MODEL_PRESETS));
  });

  it("treats anything but a list as no presets", () => {
    expect(sanitizeHaloModelPresets(null)).toEqual([]);
  });
});

describe("ServerSettings.haloModelPresets", () => {
  it("is null until a client writes a list, and an empty list stays empty", () => {
    const decode = Schema.decodeUnknownSync(ServerSettings);

    expect(decode({}).haloModelPresets).toBeNull();
    expect(decode({ haloModelPresets: [] }).haloModelPresets).toEqual([]);
  });
});
