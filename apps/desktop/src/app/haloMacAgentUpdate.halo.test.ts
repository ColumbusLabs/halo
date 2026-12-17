import { describe, expect, it } from "vite-plus/test";

import { shouldUpdateMacAgent, type ShouldUpdateMacAgentInput } from "./haloMacAgentUpdate.halo.ts";

const VALID_UPDATE_INPUT: ShouldUpdateMacAgentInput = {
  platform: "darwin",
  isPackaged: true,
  configExists: true,
  installedVersion: 1,
  bundledVersion: 2,
  nodePath: "/opt/homebrew/bin/node",
  nodeExists: true,
};

describe("shouldUpdateMacAgent", () => {
  it("returns true when macOS packaged app sees an older installed helper with a valid node path", () => {
    expect(shouldUpdateMacAgent(VALID_UPDATE_INPUT)).toBe(true);
  });

  it("treats a missing installedVersion as version 1", () => {
    expect(
      shouldUpdateMacAgent({
        ...VALID_UPDATE_INPUT,
        installedVersion: undefined,
        bundledVersion: 2,
      }),
    ).toBe(true);
    expect(
      shouldUpdateMacAgent({
        ...VALID_UPDATE_INPUT,
        installedVersion: undefined,
        bundledVersion: 1,
      }),
    ).toBe(false);
  });

  it("returns false when platform is not darwin", () => {
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, platform: "linux" })).toBe(false);
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, platform: "win32" })).toBe(false);
  });

  it("returns false when app is not packaged", () => {
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, isPackaged: false })).toBe(false);
  });

  it("returns false when config does not exist", () => {
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, configExists: false })).toBe(false);
  });

  it("returns false when installed version is already equal to or newer than bundled version", () => {
    expect(
      shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, installedVersion: 2, bundledVersion: 2 }),
    ).toBe(false);
    expect(
      shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, installedVersion: 3, bundledVersion: 2 }),
    ).toBe(false);
  });

  it("returns false when nodePath is missing or blank", () => {
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, nodePath: "" })).toBe(false);
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, nodePath: "   " })).toBe(false);
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, nodePath: null })).toBe(false);
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, nodePath: undefined })).toBe(false);
  });

  it("returns false when node binary does not exist", () => {
    expect(shouldUpdateMacAgent({ ...VALID_UPDATE_INPUT, nodeExists: false })).toBe(false);
  });
});
