import { describe, expect, it } from "vite-plus/test";

import startupRecoveryTemplate from "./app/startupRecovery.html?raw";
import {
  HALO_DARK_WINDOW_BACKGROUND,
  HALO_LIGHT_WINDOW_BACKGROUND,
} from "./haloDesktopIdentity.halo.ts";
import {
  haloPermissionHelperTemplate,
  haloStartupRecoveryTemplate,
} from "./haloDesktopHtml.halo.ts";
import permissionHelperTemplate from "./permissions/macPermissionHelper.html?raw";

describe("haloDesktopHtml", () => {
  it("paints the startup recovery page with Halo's window backgrounds", () => {
    const html = haloStartupRecoveryTemplate(startupRecoveryTemplate);

    expect(html).toContain(`--bg: ${HALO_LIGHT_WINDOW_BACKGROUND};`);
    expect(html).toContain(`--bg: ${HALO_DARK_WINDOW_BACKGROUND};`);
    expect(html).not.toContain("--bg: #fff;");
    expect(html).not.toContain("--bg: #000;");
  });

  it("names Halo on the permission helper's drag row", () => {
    const html = haloPermissionHelperTemplate(permissionHelperTemplate, "Halo");

    expect(html).toContain('draggable="false" />Halo');
    expect(html).not.toContain('draggable="false" />T3 Code');
  });
});
