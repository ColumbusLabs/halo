import {
  HALO_GLYPH_PATH,
  HALO_GLYPH_VIEW_BOX,
  haloProductName,
} from "@t3tools/shared/haloProductName";

const SPLASH_LOGO = /<img id="boot-shell-logo"[^>]*>/;
const HALO_SPLASH_LOGO = `<svg id="boot-shell-logo" viewBox="${HALO_GLYPH_VIEW_BOX}" role="img" aria-label="Halo" fill="currentColor"><path d="${HALO_GLYPH_PATH}" /></svg>`;

// Halo's tab, bookmark and home-screen icons live in public/halo, leaving upstream's files as they are.
const UPSTREAM_ICON = /<link rel="icon"[^>]*>/;
const HALO_ICON = `<link rel="icon" href="/halo/icon-48x48.png" sizes="48x48" type="image/png" />`;
const UPSTREAM_TOUCH_ICON = /<link rel="apple-touch-icon"[^>]*>/;
const HALO_TOUCH_ICON = `<link rel="apple-touch-icon" href="/halo/apple-touch-icon.png" />`;
const UPSTREAM_MANIFEST = /<link rel="manifest"[^>]*>/;
const HALO_MANIFEST = `<link rel="manifest" href="/halo/manifest.webmanifest" />`;

const RESERVED_IRIS_ENTRY = /("iris",)/;
const STORED_THEME_LINE = /const storedTheme = window\.localStorage\.getItem\("t3code:theme"\);/;
const HALO_STORED_THEME_LINE =
  'const rawStoredTheme = window.localStorage.getItem("t3code:theme");\n          const storedTheme = rawStoredTheme === "halo-charcoal" ? "dark" : rawStoredTheme;';
const HALF_CUSTOM_THEME_LINE = /let halfCustomTheme = null;/;
const HALO_HALF_CUSTOM_THEME_LINE =
  "let halfCustomTheme = null;\n          let halfIsDefault = false;";
const HALF_ID_LINE = /const halfId = LEGACY_THEME_IDS\[candidate\] \?\? candidate;/;
const HALO_HALF_ID_LINE =
  'if (candidate === "halo-charcoal" || candidate === wantedMode) {\n                halfIsDefault = true;\n              }\n              const halfId = halfIsDefault ? "" : (LEGACY_THEME_IDS[candidate] ?? candidate);';
const HALF_IS_DARK_CHECK = /halfThemeId !== null\n(\s*)\? wantedMode === "dark"/;
const HALO_HALF_IS_DARK_CHECK = 'halfThemeId !== null || halfIsDefault\n$1? wantedMode === "dark"';
const EFFECTIVE_THEME_BLOCK =
  /const effectiveIsThemed = halfThemeId !== null \|\| isThemed;\n(\s*)const effectiveThemeId = halfThemeId \?\? themeId;\n\s*const effectiveCustomTheme = halfThemeId !== null \? halfCustomTheme : customTheme;\n\s*const effectiveThemeMode = halfThemeId !== null \? wantedMode : themeMode;/;
const HALO_EFFECTIVE_THEME_BLOCK =
  'const effectiveIsThemed = halfIsDefault ? false : halfThemeId !== null || isThemed;\n$1const effectiveThemeId = halfIsDefault ? "" : (halfThemeId ?? themeId);\n$1const effectiveCustomTheme = halfIsDefault ? null : halfThemeId !== null ? halfCustomTheme : customTheme;\n$1const effectiveThemeMode = halfIsDefault ? null : halfThemeId !== null ? wantedMode : themeMode;';
const HAS_SELECTION_LINE =
  /const hasSelection = halfThemeId !== null \|\| \(isKnownTheme && storedTheme !== null\);/;
const HALO_HAS_SELECTION_LINE =
  "const hasSelection = halfThemeId !== null || halfIsDefault || (isKnownTheme && storedTheme !== null);";

/**
 * Brands the document that shows before the app's own code runs, sets Halo's charcoal dark boot
 * palette, normalizes legacy `halo-charcoal` preferences and halves to default, and marks it as
 * Halo's for `haloBranding.halo.ts`. Other documents, such as a test runner's, pass through
 * unmarked.
 */
export function haloIndexHtml(html: string): string {
  if (!SPLASH_LOGO.test(html)) return html;
  let transformed = html
    .replace(SPLASH_LOGO, HALO_SPLASH_LOGO)
    .replace("<html", "<html data-halo-app")
    .replace(UPSTREAM_ICON, HALO_ICON)
    .replace(UPSTREAM_TOUCH_ICON, HALO_TOUCH_ICON)
    .replace(UPSTREAM_MANIFEST, HALO_MANIFEST)
    .replaceAll("#000000", "#191919")
    .replaceAll("#f5f5f5", "#ececec");

  if (!transformed.includes('"halo-charcoal"')) {
    transformed = transformed
      .replace(RESERVED_IRIS_ENTRY, '$1\n          "halo-charcoal",')
      .replace(STORED_THEME_LINE, HALO_STORED_THEME_LINE)
      .replace(HALF_CUSTOM_THEME_LINE, HALO_HALF_CUSTOM_THEME_LINE)
      .replace(HALF_ID_LINE, HALO_HALF_ID_LINE)
      .replace(HALF_IS_DARK_CHECK, HALO_HALF_IS_DARK_CHECK)
      .replace(EFFECTIVE_THEME_BLOCK, HALO_EFFECTIVE_THEME_BLOCK)
      .replace(HAS_SELECTION_LINE, HALO_HAS_SELECTION_LINE);
  }

  return haloProductName(transformed);
}
