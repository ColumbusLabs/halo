import type { MobileFontFamilies, MobileFontId } from "./fontFamilies";

// Bold maps to SemiBold, the weight Claude's iOS app uses. Keep names aligned with app.config.ts.
export const HALO_INSTRUMENT_SANS_FAMILIES = {
  regular: "InstrumentSans-Regular",
  medium: "InstrumentSans-Medium",
  semibold: "InstrumentSans-SemiBold",
  bold: "InstrumentSans-SemiBold",
} as const satisfies MobileFontFamilies;

export function haloDefaultMobileFontId(os: string): MobileFontId {
  return os === "ios" ? "instrument-sans" : "dm-sans";
}

export function isMobileFontId(value: unknown): value is MobileFontId {
  return value === "system" || value === "dm-sans" || value === "instrument-sans";
}
