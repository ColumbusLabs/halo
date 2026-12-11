import { msg, setLocale } from "gt-i18n";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { haloAppText } from "./haloProductName.halo.ts";
import { m } from "./messages.ts";

const COULD_NOT_START = msg("T3 Code could not start");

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
});
