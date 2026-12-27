// Halo replaces the official app on this machine, so it keeps T3 Code's data identifiers (the
// `~/.t3` home, the `t3code-v2` profile and the `t3code` URL scheme) and changes only what people
// see. Build identity lives in scripts/lib/halo-desktop-build.ts.
export const HALO_DESKTOP_BASE_NAME = "Halo";
/** HALO_DESKTOP_APP_ID in scripts/lib/halo-desktop-build.ts, the bundle Halo is signed as. */
export const HALO_DESKTOP_BUNDLE_ID = "com.columbuslabs.halo.desktop";
export const HALO_DARK_WINDOW_BACKGROUND = "#191919";
export const HALO_LIGHT_WINDOW_BACKGROUND = "#fcfcfc";

export function haloDesktopDisplayName(stageLabel: string): string {
  return stageLabel === "Dev" ? `${HALO_DESKTOP_BASE_NAME} (Dev)` : HALO_DESKTOP_BASE_NAME;
}

export function haloElectronAppName(stageLabel: string): string {
  return stageLabel === "Dev" ? `${HALO_DESKTOP_BASE_NAME} Dev` : HALO_DESKTOP_BASE_NAME;
}

/** Where people download Halo desktop again when it cannot start. */
export const HALO_DESKTOP_RELEASES_URL = "https://github.com/ColumbusLabs/halo/releases";

/**
 * Squirrel.Mac stages updates in a cache folder named for the running bundle, and `appUserModelId`
 * keeps T3 Code's ID. Unit tests run outside Electron and keep upstream's folder.
 */
export function haloSquirrelBundleId(
  appUserModelId: string,
  inElectron = process.versions.electron !== undefined,
): string {
  return inElectron && appUserModelId === "com.t3tools.t3code"
    ? HALO_DESKTOP_BUNDLE_ID
    : appUserModelId;
}
