export const HALO_DESKTOP_APP_ID = "com.columbuslabs.halo.desktop";
export const HALO_DESKTOP_UPDATE_REPOSITORY = "ColumbusLabs/halo";
export const HALO_DESKTOP_ARTIFACT_NAME = "Halo-${version}-${arch}.${ext}";
export const HALO_DESKTOP_MAC_ICON_PNG = "apps/desktop/resources/halo/icon-macos.png";
/** Relative to the staged resources directory. */
export const HALO_DESKTOP_DMG_BACKGROUND_SVG = "halo/dmg-background.svg";

/** macOS shows these in permission prompts, so they name the app people actually run. */
export function haloUsageDescriptions<T extends Record<string, unknown>>(info: T): T {
  return Object.fromEntries(
    Object.entries(info).map(([key, value]) => [
      key,
      key.endsWith("UsageDescription") && typeof value === "string"
        ? value.replaceAll("T3 Code", "Halo")
        : value,
    ]),
  ) as T;
}

export const HALO_DESKTOP_MAC_ENTITLEMENTS = "apps/desktop/resources/halo/entitlements.mac.plist";

export const HALO_MAC_AGENT_EXTRA_RESOURCES = [
  {
    from: "scripts/halo-mac-agent",
    to: "halo-mac-agent",
    filter: ["*.halo.ts", "!*.test.ts"],
  },
] as const;

/** Halo has no Clerk passkeys, so upstream's passkey signing runs only once its profile is set. */
export function haloUsesPasskeySigning(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(env.T3CODE_MACOS_PROVISIONING_PROFILE?.trim());
}
