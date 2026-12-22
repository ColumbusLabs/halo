// Bold maps to SemiBold, the weight Claude's iOS app uses. Keep names aligned with app.config.ts.
export const HALO_INSTRUMENT_SANS_FAMILIES = {
  regular: "InstrumentSans-Regular",
  medium: "InstrumentSans-Medium",
  semibold: "InstrumentSans-SemiBold",
  bold: "InstrumentSans-SemiBold",
} as const;

export function haloDefaultMobileFontId(os: string) {
  return os === "ios" ? "instrument-sans" : "dm-sans";
}

export function isMobileFontId(value: unknown): value is "system" | "dm-sans" | "instrument-sans" {
  return value === "system" || value === "dm-sans" || value === "instrument-sans";
}
