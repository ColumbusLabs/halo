import { describe, expect, it, vi } from "vite-plus/test";

import indexHtml from "../index.html?raw";
import { haloIndexHtml } from "../vite/haloIndexHtml.halo";
import {
  canonicalThemePreference,
  CUSTOM_THEMES_STORAGE_KEY,
  getThemeColorsForMode,
  getThemeDefinition,
  getThemePreferenceMode,
  GROVE_THEME,
  HALO_CHARCOAL_THEME,
  invalidateCustomThemes,
  isKnownThemePreference,
  normalizeThemeHalvesForBase,
  OCEAN_THEME,
  parseThemeHalves,
  resolveDesktopTheme,
  resolveThemeAppearance,
  resolveThemeHalf,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  toCanonicalThemeColor,
} from "./themePalette";

const THEME_STORAGE_KEY = "t3code:theme";

const haloBootScript = (() => {
  const transformed = haloIndexHtml(indexHtml);
  const match = transformed.match(/<script>([\s\S]*?)<\/script>/);
  if (!match?.[1]) throw new Error("Could not find the inline boot script in Halo index.html");
  return match[1];
})();

interface BootResult {
  isDark: boolean;
  themeId: string | undefined;
  themeSelected: string | undefined;
  backgroundColor: string;
  bootVariables: Record<string, string>;
  metaContent: string | null;
}

function runHaloBootScript(options: {
  storage?: Record<string, string>;
  prefersDark: boolean;
}): BootResult {
  const classes = new Set<string>();
  const bootVariables: Record<string, string> = {};
  const meta = {
    content: null as string | null,
    setAttribute(_name: string, value: string) {
      this.content = value;
    },
  };
  const documentElement = {
    dataset: {} as Record<string, string | undefined>,
    classList: {
      add: (name: string) => void classes.add(name),
      remove: (name: string) => void classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    style: {
      backgroundColor: "",
      setProperty: (name: string, value: string) => {
        bootVariables[name] = value;
      },
    },
  };
  const fakeDocument = {
    documentElement,
    querySelectorAll: (selector: string) => (selector === 'meta[name="theme-color"]' ? [meta] : []),
  };
  const fakeWindow = {
    localStorage: {
      getItem: (key: string): string | null => options.storage?.[key] ?? null,
    },
    matchMedia: () => ({ matches: options.prefersDark }),
  };
  const fakeCss = {
    supports: (property: string, value: string) =>
      property === "color" && toCanonicalThemeColor(value) !== null,
  };

  new Function("window", "document", "CSS", haloBootScript)(fakeWindow, fakeDocument, fakeCss);

  return {
    isDark: classes.has("dark"),
    themeId: documentElement.dataset.themeId,
    themeSelected: documentElement.dataset.themeSelected,
    backgroundColor: documentElement.style.backgroundColor,
    bootVariables,
    metaContent: meta.content,
  };
}

const LIGHT_ONLY_ROSEWOOD = {
  id: "rosewood-light",
  label: "Rosewood Light",
  appearance: "light",
  colors: { canvas: "#f8fbff", text: "#10243d", accent: "#5b6cff", chrome: "#f8fbff" },
};

describe("legacy halo-charcoal normalization", () => {
  it("normalizes legacy halo-charcoal to default while honoring light, dark, and system modes", () => {
    expect(isKnownThemePreference(HALO_CHARCOAL_THEME.id)).toBe(true);
    expect(canonicalThemePreference(HALO_CHARCOAL_THEME.id)).toBe("dark");
    expect(getThemeDefinition(HALO_CHARCOAL_THEME.id)).toBeNull();
    expect(getThemePreferenceMode(HALO_CHARCOAL_THEME.id)).toBe("dark");

    // Without explicit mode, legacy halo-charcoal stays dark (default Halo Charcoal).
    expect(resolveThemeAppearance(HALO_CHARCOAL_THEME.id, false)).toBe("dark");
    expect(resolveDesktopTheme(HALO_CHARCOAL_THEME.id)).toBe("dark");

    // Explicit light mode and system mode on light OS are honored instead of locking dark.
    expect(resolveThemeAppearance(HALO_CHARCOAL_THEME.id, true, false, "light")).toBe("light");
    expect(resolveDesktopTheme(HALO_CHARCOAL_THEME.id, false, "light")).toBe("light");
    expect(resolveThemeAppearance(HALO_CHARCOAL_THEME.id, false, true, "system")).toBe("light");
    expect(resolveThemeAppearance(HALO_CHARCOAL_THEME.id, true, true, "system")).toBe("dark");
    expect(resolveDesktopTheme(HALO_CHARCOAL_THEME.id, true, "system")).toBe("system");
  });

  it("preserves custom halves with legacy halo-charcoal base or half", () => {
    // Base halo-charcoal + custom light half.
    const lightOceanHalves = normalizeThemeHalvesForBase(
      canonicalThemePreference(HALO_CHARCOAL_THEME.id),
      parseThemeHalves(JSON.stringify({ light: OCEAN_THEME.id, dark: HALO_CHARCOAL_THEME.id })),
    );
    expect(lightOceanHalves).toEqual({ light: OCEAN_THEME.id });
    expect(resolveThemeHalf("dark", lightOceanHalves, "light")).toBe(OCEAN_THEME.id);
    expect(resolveThemeHalf("dark", lightOceanHalves, "dark")).toBe("dark");

    // Redundant halo-charcoal half on default base does not create a fake mix.
    expect(
      normalizeThemeHalvesForBase(
        "system",
        parseThemeHalves(JSON.stringify({ dark: HALO_CHARCOAL_THEME.id })),
      ),
    ).toBeNull();

    // Themed base (Grove) + legacy dark halo-charcoal half keeps default dark on dark mode.
    const groveWithCharcoalDark = normalizeThemeHalvesForBase(
      GROVE_THEME.id,
      parseThemeHalves(JSON.stringify({ dark: HALO_CHARCOAL_THEME.id })),
    );
    expect(groveWithCharcoalDark).toEqual({ dark: "dark" });
    expect(resolveThemeHalf(GROVE_THEME.id, groveWithCharcoalDark, "light")).toBe(GROVE_THEME.id);
    expect(resolveThemeHalf(GROVE_THEME.id, groveWithCharcoalDark, "dark")).toBe("dark");
    expect(
      getThemeDefinition(resolveThemeHalf(GROVE_THEME.id, groveWithCharcoalDark, "dark")),
    ).toBeNull();

    // Light-only custom base + legacy dark halo-charcoal half allows dark/system mode.
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) =>
          key === CUSTOM_THEMES_STORAGE_KEY ? JSON.stringify([LIGHT_ONLY_ROSEWOOD]) : null,
      },
    });
    invalidateCustomThemes();
    try {
      const rosewoodHalves = normalizeThemeHalvesForBase(
        LIGHT_ONLY_ROSEWOOD.id,
        parseThemeHalves(JSON.stringify({ dark: HALO_CHARCOAL_THEME.id })),
      );
      expect(rosewoodHalves).toEqual({ dark: "dark" });
      expect(
        resolveThemeAppearance(LIGHT_ONLY_ROSEWOOD.id, true, true, "system", rosewoodHalves),
      ).toBe("dark");
      expect(resolveDesktopTheme(LIGHT_ONLY_ROSEWOOD.id, true, "system", rosewoodHalves)).toBe(
        "system",
      );
    } finally {
      vi.unstubAllGlobals();
      invalidateCustomThemes();
    }
  });

  it("matches runtime behavior in the Halo index.html boot script across modes and custom halves", () => {
    // Legacy halo-charcoal without explicit mode boots Halo default dark (#191919, no themeId).
    const legacyDark = runHaloBootScript({
      storage: { [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id },
      prefersDark: false,
    });
    expect(legacyDark.isDark).toBe(true);
    expect(legacyDark.themeId).toBeUndefined();
    expect(legacyDark.backgroundColor).toBe("#191919");

    // Legacy halo-charcoal with explicit light mode boots light (#ffffff, no themeId).
    const legacyLight = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light",
      },
      prefersDark: true,
    });
    expect(legacyLight.isDark).toBe(false);
    expect(legacyLight.themeId).toBeUndefined();
    expect(legacyLight.backgroundColor).toBe("#ffffff");

    // Legacy halo-charcoal with system/follow-system honors light OS and dark OS.
    const legacySystemLight = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id,
        [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true",
      },
      prefersDark: false,
    });
    expect(legacySystemLight.isDark).toBe(false);
    expect(legacySystemLight.themeId).toBeUndefined();
    expect(legacySystemLight.backgroundColor).toBe("#ffffff");

    const legacySystemDark = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system",
      },
      prefersDark: true,
    });
    expect(legacySystemDark.isDark).toBe(true);
    expect(legacySystemDark.themeId).toBeUndefined();
    expect(legacySystemDark.backgroundColor).toBe("#191919");

    // Base halo-charcoal + custom light half honors Ocean light on light OS.
    const oceanLightChrome = getThemeColorsForMode(OCEAN_THEME, "light")!.chrome;
    const baseCharcoalWithOceanLight = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system",
        [THEME_HALVES_STORAGE_KEY]: JSON.stringify({ light: OCEAN_THEME.id }),
      },
      prefersDark: false,
    });
    expect(baseCharcoalWithOceanLight.isDark).toBe(false);
    expect(baseCharcoalWithOceanLight.themeId).toBe(OCEAN_THEME.id);
    expect(baseCharcoalWithOceanLight.backgroundColor).toBe(oceanLightChrome);

    // Light-only custom base + legacy dark halo-charcoal half boots Halo default dark on dark OS
    // and Rosewood light on light OS.
    const rosewoodDarkOs = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: LIGHT_ONLY_ROSEWOOD.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system",
        [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([LIGHT_ONLY_ROSEWOOD]),
        [THEME_HALVES_STORAGE_KEY]: JSON.stringify({ dark: HALO_CHARCOAL_THEME.id }),
      },
      prefersDark: true,
    });
    expect(rosewoodDarkOs.isDark).toBe(true);
    expect(rosewoodDarkOs.themeId).toBeUndefined();
    expect(rosewoodDarkOs.backgroundColor).toBe("#191919");
    expect(rosewoodDarkOs.themeSelected).toBe("true");

    const rosewoodLightOs = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: LIGHT_ONLY_ROSEWOOD.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system",
        [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([LIGHT_ONLY_ROSEWOOD]),
        [THEME_HALVES_STORAGE_KEY]: JSON.stringify({ dark: HALO_CHARCOAL_THEME.id }),
      },
      prefersDark: false,
    });
    expect(rosewoodLightOs.isDark).toBe(false);
    expect(rosewoodLightOs.themeId).toBe(LIGHT_ONLY_ROSEWOOD.id);
    expect(rosewoodLightOs.backgroundColor).toBe("#f8fbff");

    // Reserved id prevents a custom theme named "halo-charcoal" from hijacking boot.
    const hijacked = runHaloBootScript({
      storage: {
        [THEME_STORAGE_KEY]: HALO_CHARCOAL_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "dark",
        [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([
          {
            id: HALO_CHARCOAL_THEME.id,
            label: "Hijack",
            appearance: "dark",
            colors: { canvas: "#ff00ff", text: "#ffffff", accent: "#00ff00", chrome: "#ff00ff" },
          },
        ]),
      },
      prefersDark: true,
    });
    expect(hijacked.themeId).toBeUndefined();
    expect(hijacked.backgroundColor).toBe("#191919");
  });
});
