import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";

import { describe, expect, it } from "vite-plus/test";

import config from "../../app.config.ts";
import {
  HALO_INSTRUMENT_SANS_FAMILIES,
  haloDefaultMobileFontId,
  isMobileFontId,
} from "./fontFamilies.halo";

const requireFromApp = NodeModule.createRequire(new URL("../../package.json", import.meta.url));

function postScriptName(fontPath: string): string {
  const font = NodeFS.readFileSync(fontPath);
  const tableCount = font.readUInt16BE(4);
  for (let table = 0; table < tableCount; table += 1) {
    const record = 12 + table * 16;
    if (font.toString("latin1", record, record + 4) !== "name") continue;
    const offset = font.readUInt32BE(record + 8);
    const count = font.readUInt16BE(offset + 2);
    const strings = offset + font.readUInt16BE(offset + 4);
    for (let entry = 0; entry < count; entry += 1) {
      const at = offset + 6 + entry * 12;
      if (font.readUInt16BE(at) !== 3 || font.readUInt16BE(at + 6) !== 6) continue;
      const start = strings + font.readUInt16BE(at + 10);
      return Buffer.from(font.subarray(start, start + font.readUInt16BE(at + 8)))
        .swap16()
        .toString("utf16le");
    }
  }
  throw new Error(`${fontPath} has no PostScript name`);
}

function bundledFonts() {
  const plugin = config.plugins?.find(
    (entry): entry is [string, { ios: { fonts: string[] }; android: { fonts: object[] } }] =>
      Array.isArray(entry) && entry[0] === "expo-font",
  );
  if (plugin === undefined) throw new Error("expo-font plugin is missing");
  const { ios, android } = plugin[1];
  return {
    ios: ios.fonts.map((path) =>
      postScriptName(
        path.startsWith("./")
          ? new URL(`../../${path}`, import.meta.url).pathname
          : requireFromApp.resolve(path),
      ),
    ),
    android: android.fonts.map((family) => (family as { fontFamily: string }).fontFamily),
  };
}

describe("mobile font families", () => {
  it("defaults to Instrument Sans on iOS and keeps DM Sans on Android", () => {
    expect(haloDefaultMobileFontId("ios")).toBe("instrument-sans");
    expect(haloDefaultMobileFontId("android")).toBe("dm-sans");
  });

  it.each(["system", "dm-sans", "instrument-sans"])("keeps the saved %s choice", (id) => {
    expect(isMobileFontId(id)).toBe(true);
  });

  it.each([undefined, null, "anthropic-sans", 3])("rejects %j so it falls back", (value) => {
    expect(isMobileFontId(value)).toBe(false);
  });

  it("bundles a font file for every Instrument Sans family name on both platforms", () => {
    const fonts = bundledFonts();
    for (const name of new Set(Object.values(HALO_INSTRUMENT_SANS_FAMILIES))) {
      expect(fonts.ios).toContain(name);
      expect(fonts.android).toContain(name);
    }
    // Italics come from the family's own italic faces, found by font traits on iOS.
    expect(fonts.ios).toEqual(
      expect.arrayContaining(["InstrumentSans-Italic", "InstrumentSans-SemiBoldItalic"]),
    );
  });
});
