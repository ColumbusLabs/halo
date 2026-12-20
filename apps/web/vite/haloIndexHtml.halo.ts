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

const BUILT_IN_PALETTES_END = /(\n\s*\};\s*\n\s*const BUILT_IN_THEME_MODES\b)/;
const HALO_CHARCOAL_BOOT_PALETTE = `
          "halo-charcoal": {
            dark: {
              background: "#191919",
              foreground: "#ececec",
              accent: "#ececec",
              chrome: "#191919",
            },
          },`;
const RESERVED_IRIS_ENTRY = /("iris",)/;
const BASE_APPEARANCE_LINE =
  /const baseAppearance = customTheme \? customTheme\.appearance : "light";/;
const HALO_BASE_APPEARANCE_LINE =
  'const baseAppearance = customTheme ? customTheme.appearance : builtInModes && !builtInModes.includes("light") ? "dark" : "light";';

/**
 * Brands the document that shows before the app's own code runs, sets Halo's charcoal dark boot
 * palette, and marks it as Halo's for `haloBranding.halo.ts`. Other documents, such as a test
 * runner's, pass through unmarked.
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
      .replace(BUILT_IN_PALETTES_END, `${HALO_CHARCOAL_BOOT_PALETTE}$1`)
      .replace(RESERVED_IRIS_ENTRY, '$1\n          "halo-charcoal",')
      .replace(BASE_APPEARANCE_LINE, HALO_BASE_APPEARANCE_LINE);
  }

  return haloProductName(transformed);
}
