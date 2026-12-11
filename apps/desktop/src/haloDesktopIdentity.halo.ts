// Halo replaces the official app on this machine, so it keeps T3 Code's data identifiers (the
// `~/.t3` home, the `t3code-v2` profile and the `t3code` URL scheme) and changes only what people
// see. Build identity lives in scripts/lib/halo-desktop-build.ts.
export const HALO_DESKTOP_BASE_NAME = "Halo";

export function haloDesktopDisplayName(stageLabel: string): string {
  return stageLabel === "Dev" ? `${HALO_DESKTOP_BASE_NAME} (Dev)` : HALO_DESKTOP_BASE_NAME;
}

/** Where people download Halo desktop again when it cannot start. */
export const HALO_DESKTOP_RELEASES_URL = "https://github.com/ColumbusLabs/halo/releases";
