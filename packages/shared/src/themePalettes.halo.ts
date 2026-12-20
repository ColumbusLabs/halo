import type { ThemeColors, ThemeDefinition } from "./themePalettes.ts";

export const HALO_CHARCOAL_THEME_ID = "halo-charcoal";

/** The dark palette of Halo on iPhone, over whatever roles it leaves to the standard dark theme. */
export function haloCharcoalTheme(base: ThemeColors): ThemeDefinition {
  return {
    id: HALO_CHARCOAL_THEME_ID,
    label: "Halo Charcoal",
    appearance: "dark",
    colors: {
      ...base,
      canvas: "#191919",
      chrome: "#191919",
      toolbar: "#191919",
      toolbarForeground: "#ececec",
      toolbarBorder: "#2c2c2e",
      toolbarControl: "#212121",
      toolbarControlForeground: "#ececec",
      toolbarControlHover: "#262626",
      surface: "#212121",
      surfaceRaised: "#212121",
      surfaceOverlay: "#212121",
      text: "#ececec",
      textMuted: "#949494",
      border: "#2c2c2e",
      input: "#323234",
      secondary: "#212121",
      secondaryForeground: "#ececec",
      muted: "#212121",
      mutedForeground: "#949494",
      placeholder: "#949494",
      secondaryLabel: "#949494",
      iconMuted: "#949494",
      accentSurface: "#262626",
      accentSurfaceForeground: "#ececec",
      messageSurface: "#18202b",
      messageForeground: "#ececec",
      codeBackground: "#212121",
      codeForeground: "#ececec",
      sidebar: "#161616",
      sidebarForeground: "#ececec",
      sidebarMutedForeground: "#b4b4b4",
      sidebarControlSurface: "#242424",
      sidebarRowHover: "#222222",
      sidebarRowActive: "#262626",
      sidebarRowSelected: "#262626",
      sidebarBorder: "#262626",
      terminalBackground: "#191919",
      terminalForeground: "#ececec",
    },
  };
}
