import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProviderInstanceId } from "./providerInstance.ts";
import {
  applyHaloModelPresetChange,
  HALO_MAX_MODEL_PRESETS,
  sanitizeHaloModelPresets,
} from "./haloModelPresets.halo.ts";
import { ServerSettings } from "./settings.ts";

const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };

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

describe("applyHaloModelPresetChange", () => {
  const otherSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
  };

  it("composes concurrent add, rename, default, move, reorder, and remove by id", () => {
    const afterAddA = applyHaloModelPresetChange(null, {
      op: "add",
      preset: { id: "a", selection, isDefault: true },
    });
    const afterAddB = applyHaloModelPresetChange(afterAddA, {
      op: "add",
      preset: { id: "b", selection: otherSelection },
    });
    // Another device renames `a` without knowing about `b`; `b` and `a`'s default stay intact.
    const afterRenameA = applyHaloModelPresetChange(afterAddB, {
      op: "update",
      id: "a",
      label: "  Primary  ",
    });
    expect(afterRenameA).toEqual([
      { id: "a", selection, label: "Primary", isDefault: true },
      { id: "b", selection: otherSelection },
    ]);

    // Starring `b` switches default; clearing `a` afterward does not disturb `b`.
    const defaultB = applyHaloModelPresetChange(afterRenameA, {
      op: "setDefault",
      id: "b",
      isDefault: true,
    });
    expect(
      applyHaloModelPresetChange(defaultB, { op: "setDefault", id: "a", isDefault: false }),
    ).toEqual([
      { id: "a", selection, label: "Primary" },
      { id: "b", selection: otherSelection, isDefault: true },
    ]);

    // Move and reorder preserve concurrently added presets omitted from the reorder list.
    const moved = applyHaloModelPresetChange(defaultB, { op: "move", id: "b", step: -1 });
    expect(moved.map((p) => p.id)).toEqual(["b", "a"]);
    const withC = applyHaloModelPresetChange(moved, {
      op: "add",
      preset: { id: "c", selection },
    });
    expect(
      applyHaloModelPresetChange(withC, { op: "reorder", ids: ["a", "b"] }).map((p) => p.id),
    ).toEqual(["a", "b", "c"]);

    // Updating a removed preset does not resurrect it, and starring it does not clear others.
    const withoutA = applyHaloModelPresetChange(withC, { op: "remove", id: "a" });
    expect(
      applyHaloModelPresetChange(withoutA, { op: "update", id: "a", label: "Ghost" }).map(
        (p) => p.id,
      ),
    ).toEqual(["b", "c"]);
    expect(
      applyHaloModelPresetChange(withoutA, { op: "setDefault", id: "a", isDefault: true }),
    ).toEqual(withoutA);
  });

  it(`does not exceed ${HALO_MAX_MODEL_PRESETS} presets on add`, () => {
    const full = Array.from({ length: HALO_MAX_MODEL_PRESETS }, (_, index) => ({
      id: `p${index}`,
      selection,
    }));
    expect(
      applyHaloModelPresetChange(full, { op: "add", preset: { id: "extra", selection } }),
    ).toEqual(full);
  });
});
