import {
  HALO_GLYPH_PATH,
  HALO_GLYPH_VIEW_BOX,
  haloProductName,
} from "@t3tools/shared/haloProductName";

const SPLASH_LOGO = /<img id="boot-shell-logo"[^>]*>/;
const HALO_SPLASH_LOGO = `<svg id="boot-shell-logo" viewBox="${HALO_GLYPH_VIEW_BOX}" role="img" aria-label="Halo" fill="currentColor"><path d="${HALO_GLYPH_PATH}" /></svg>`;

/**
 * Brands the document that shows before the app's own code runs, and marks it as Halo's for
 * `haloBranding.halo.ts`. Other documents, such as a test runner's, pass through unmarked.
 */
export function haloIndexHtml(html: string): string {
  if (!SPLASH_LOGO.test(html)) return html;
  return haloProductName(
    html.replace(SPLASH_LOGO, HALO_SPLASH_LOGO).replace("<html", "<html data-halo-app"),
  );
}
