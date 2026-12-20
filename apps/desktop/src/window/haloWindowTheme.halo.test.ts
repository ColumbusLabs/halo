import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { afterEach, describe } from "vite-plus/test";

import {
  HALO_DARK_WINDOW_BACKGROUND,
  HALO_LIGHT_WINDOW_BACKGROUND,
} from "../haloDesktopIdentity.halo.ts";
import {
  getLiveHaloWindowTheme,
  loadPersistedHaloWindowTheme,
  normalizeHaloWindowBackgroundColor,
  persistHaloWindowTheme,
  readPersistedHaloWindowTheme,
  resolveHaloWindowBackgroundColor,
  setLiveHaloWindowTheme,
} from "./haloWindowTheme.halo.ts";

afterEach(() => {
  setLiveHaloWindowTheme(null);
});

describe("haloWindowTheme", () => {
  it("normalizes hex, rgb, rgba, and srgb colors into 6-digit lowercase hex", () => {
    expect(normalizeHaloWindowBackgroundColor("#191919")).toBe("#191919");
    expect(normalizeHaloWindowBackgroundColor("#ABC")).toBe("#aabbcc");
    expect(normalizeHaloWindowBackgroundColor("rgb(25, 25, 25)")).toBe("#191919");
    expect(normalizeHaloWindowBackgroundColor("rgba(252, 252, 252, 1)")).toBe("#fcfcfc");
    expect(normalizeHaloWindowBackgroundColor("rgba(0, 0, 0, 0)")).toBeNull();
    expect(normalizeHaloWindowBackgroundColor("color(srgb 0.1 0.2 0.3)")).toBe("#1a334d");
    expect(normalizeHaloWindowBackgroundColor("transparent")).toBeNull();
  });

  it.effect("persists and reloads themeSource and custom canvas hex under stateDir", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "halo-window-theme-" });
      const saved = persistHaloWindowTheme({
        stateDir,
        themeSource: "dark",
        backgroundColor: "rgb(30, 34, 42)",
        shouldUseDarkColors: true,
      });
      expect(saved).toEqual({ themeSource: "dark", backgroundColor: "#1e222a" });

      setLiveHaloWindowTheme(null);
      const loaded = loadPersistedHaloWindowTheme(stateDir);
      expect(loaded).toEqual({ themeSource: "dark", backgroundColor: "#1e222a" });
      expect(getLiveHaloWindowTheme()).toEqual({ themeSource: "dark", backgroundColor: "#1e222a" });
      expect(resolveHaloWindowBackgroundColor(true)).toBe("#1e222a");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back to Halo canvas colors when missing, corrupt, or mismatched with system appearance",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "halo-window-theme-" });
        expect(readPersistedHaloWindowTheme(stateDir)).toBeNull();
        expect(resolveHaloWindowBackgroundColor(true)).toBe(HALO_DARK_WINDOW_BACKGROUND);
        expect(resolveHaloWindowBackgroundColor(false)).toBe(HALO_LIGHT_WINDOW_BACKGROUND);

        expect(
          resolveHaloWindowBackgroundColor(false, {
            themeSource: "system",
            backgroundColor: "#1e222a",
          }),
        ).toBe(HALO_LIGHT_WINDOW_BACKGROUND);

        expect(
          resolveHaloWindowBackgroundColor(true, {
            themeSource: "system",
            backgroundColor: "#1e222a",
          }),
        ).toBe("#1e222a");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
