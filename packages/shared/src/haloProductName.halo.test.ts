import { describe, expect, it } from "vite-plus/test";

import { haloProductName } from "./haloProductName.halo.ts";

describe("haloProductName", () => {
  it.each([
    ["T3 Code failed to start", "Halo failed to start"],
    ["Restart T3 Code's backend", "Restart Halo's backend"],
    ["T3-Code-Server", "Halo-Server"],
    ["Stored in the T3 home folder", "Stored in the Halo home folder"],
    ["T3 CodeシリーズとT3 Code", "HaloシリーズとHalo"],
  ])("renames %j", (text, expected) => {
    expect(haloProductName(text)).toBe(expected);
  });

  it.each([
    "Sign in to T3 Connect",
    "Import from T3 Chat",
    "Send it to the T3 team",
    "T3 Tools’ liability is limited.",
    "Run `t3 service install` against ~/.t3 and t3code://open",
    "T3CODE_HOME",
  ])("leaves %j alone", (text) => {
    expect(haloProductName(text)).toBe(text);
  });

  it("keeps a lone T3 where the English names T3's team", () => {
    expect(haloProductName("T3 のチームに T3 Code の報告を送る", { keepBare: true })).toBe(
      "T3 のチームに Halo の報告を送る",
    );
  });
});
