import { describe, expect, it } from "vite-plus/test";

import { buildHaloPushRegistration } from "./haloPushRegistration.halo";

const validToken = "ab".repeat(32);

describe("buildHaloPushRegistration", () => {
  it("builds a production registration payload with trimmed fields", () => {
    expect(
      buildHaloPushRegistration({
        deviceId: "  install-1  ",
        token: ` ${validToken} `,
        appVariant: "production",
        bundleId: " com.columbuslabs.halo ",
        deviceName: "  Zach's iPhone  ",
      }),
    ).toEqual({
      deviceId: "install-1",
      token: validToken,
      apsEnvironment: "production",
      bundleId: "com.columbuslabs.halo",
      label: "Zach's iPhone",
    });
  });

  it("maps development appVariant to sandbox and omits blank deviceName", () => {
    expect(
      buildHaloPushRegistration({
        deviceId: "install-dev",
        token: validToken.toUpperCase(),
        appVariant: "development",
        bundleId: "com.columbuslabs.halo.dev",
        deviceName: "   ",
      }),
    ).toEqual({
      deviceId: "install-dev",
      token: validToken.toUpperCase(),
      apsEnvironment: "sandbox",
      bundleId: "com.columbuslabs.halo.dev",
    });

    expect(
      buildHaloPushRegistration({
        deviceId: "install-preview",
        token: validToken,
        appVariant: "preview",
        bundleId: "com.columbuslabs.halo.preview",
      }),
    ).toEqual({
      deviceId: "install-preview",
      token: validToken,
      apsEnvironment: "production",
      bundleId: "com.columbuslabs.halo.preview",
    });
  });

  it("returns null when token, bundleId, or deviceId is missing or invalid", () => {
    expect(
      buildHaloPushRegistration({
        deviceId: "install-1",
        token: null,
        appVariant: "production",
        bundleId: "com.columbuslabs.halo",
      }),
    ).toBeNull();

    expect(
      buildHaloPushRegistration({
        deviceId: "install-1",
        token: "too-short",
        appVariant: "production",
        bundleId: "com.columbuslabs.halo",
      }),
    ).toBeNull();

    expect(
      buildHaloPushRegistration({
        deviceId: "install-1",
        token: validToken,
        appVariant: "production",
        bundleId: "",
      }),
    ).toBeNull();

    expect(
      buildHaloPushRegistration({
        deviceId: "   ",
        token: validToken,
        appVariant: "production",
        bundleId: "com.columbuslabs.halo",
      }),
    ).toBeNull();
  });
});
