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

/**
 * Brands the document that shows before the app's own code runs, and marks it as Halo's for
 * `haloBranding.halo.ts`. Other documents, such as a test runner's, pass through unmarked.
 */
export function haloIndexHtml(html: string): string {
  if (!SPLASH_LOGO.test(html)) return html;
  return haloProductName(
    html
      .replace(SPLASH_LOGO, HALO_SPLASH_LOGO)
      .replace("<html", "<html data-halo-app")
      .replace(UPSTREAM_ICON, HALO_ICON)
      .replace(UPSTREAM_TOUCH_ICON, HALO_TOUCH_ICON)
      .replace(UPSTREAM_MANIFEST, HALO_MANIFEST),
  );
}
