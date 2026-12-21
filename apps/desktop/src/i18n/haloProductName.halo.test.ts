import { msg, setLocale } from "gt-i18n";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { haloAppText } from "./haloProductName.halo.ts";
import { m } from "./messages.ts";

const COULD_NOT_START = msg("T3 Code could not start");
const menuItems = [
  msg("New Chat"),
  msg("Find in Chat"),
  msg("Command Palette"),
  msg("Toggle Sidebar"),
];
const DESKTOP_NON_ENGLISH_LOCALES = [
  "de",
  "es",
  "fr",
  "ja",
  "ko",
  "pl",
  "pt-BR",
  "ru",
  "sv",
  "zh",
] as const;

describe("desktop product name", () => {
  // The rewrite only runs in the app itself.
  beforeAll(() => {
    Object.defineProperty(process.versions, "electron", { value: "0.0.0", configurable: true });
  });
  afterAll(async () => {
    Reflect.deleteProperty(process.versions, "electron");
    await setLocale("en");
  });

  it("names the product Halo in menus and dialogs", async () => {
    expect(m(COULD_NOT_START)).toBe("Halo could not start");
    await setLocale("de");
    expect(m(COULD_NOT_START)).toContain("Halo");
    expect(m(COULD_NOT_START)).not.toContain("T3");
  });

  it("keeps the command and data names", () => {
    expect(haloAppText("Run `t3 triage` from T3 Code")).toBe("Run `t3 triage` from Halo");
  });

  it("translates the Halo menu actions in every non-English desktop locale", async () => {
    await setLocale("en");
    const english = menuItems.map((item) => m(item));
    for (const locale of DESKTOP_NON_ENGLISH_LOCALES) {
      await setLocale(locale);
      for (const [index, item] of menuItems.entries()) {
        const label = m(item).trim();
        expect(label).not.toBe("");
        expect(label, locale).not.toBe(english[index]);
      }
    }
  });
});
