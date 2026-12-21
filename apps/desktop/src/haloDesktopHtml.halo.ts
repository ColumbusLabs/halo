import {
  HALO_DARK_WINDOW_BACKGROUND,
  HALO_LIGHT_WINDOW_BACKGROUND,
} from "./haloDesktopIdentity.halo.ts";
import { haloAppText } from "./i18n/haloProductName.halo.ts";

// Upstream's page templates carry T3 Code's window colors and name; Halo swaps its own in before
// the slots are filled. Each template is checked in haloDesktopHtml.halo.test.ts so an upstream
// edit that moves these strings fails a test instead of silently showing T3 Code's look.
export function haloStartupRecoveryTemplate(template: string): string {
  return template
    .replace("--bg: #fff;", `--bg: ${HALO_LIGHT_WINDOW_BACKGROUND};`)
    .replace("--bg: #000;", `--bg: ${HALO_DARK_WINDOW_BACKGROUND};`);
}

export function haloPermissionHelperTemplate(
  template: string,
  appName: string = haloAppText("T3 Code"),
): string {
  return template.replace(/(draggable="false" \/>)T3 Code/, `$1${appName}`);
}
