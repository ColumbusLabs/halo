import { describe, expect, it } from "vite-plus/test";

import { HALO_DESKTOP_APP_ID } from "../../../scripts/lib/halo-desktop-build.ts";
import { HALO_DESKTOP_BUNDLE_ID, haloSquirrelBundleId } from "./haloDesktopIdentity.halo.ts";

describe("haloSquirrelBundleId", () => {
  it("names Halo's own staged-update folder instead of the official app's", () => {
    expect(HALO_DESKTOP_BUNDLE_ID).toBe(HALO_DESKTOP_APP_ID);
    expect(haloSquirrelBundleId("com.t3tools.t3code", true)).toBe(HALO_DESKTOP_APP_ID);
    expect(haloSquirrelBundleId("com.t3tools.t3code.dev", true)).toBe("com.t3tools.t3code.dev");
    expect(haloSquirrelBundleId("com.t3tools.t3code", false)).toBe("com.t3tools.t3code");
  });
});
