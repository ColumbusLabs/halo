import { describe, expect, it } from "vite-plus/test";
import { HALO_CHARCOAL_THEME } from "./themePalettes.ts";

describe("HALO_CHARCOAL_THEME", () => {
  it("matches mobile's neutral charcoal palette and brightened sidebar tokens", () => {
    const { colors } = HALO_CHARCOAL_THEME;

    expect(colors.canvas).toBe("#191919");
    expect(colors.text).toBe("#ececec");
    expect(colors.textMuted).toBe("#949494");
    expect(colors.mutedForeground).toBe("#949494");
    expect(colors.placeholder).toBe("#949494");
    expect(colors.secondaryLabel).toBe("#949494");
    expect(colors.iconMuted).toBe("#949494");
    expect(colors.messageSurface).toBe("#18202b");
    expect(colors.sidebar).toBe("#161616");
    expect(colors.sidebarMutedForeground).toBe("#b4b4b4");
    expect(colors.sidebarControlSurface).toBe("#242424");
    expect(colors.sidebarRowHover).toBe("#222222");
    expect(colors.sidebarRowActive).toBe("#262626");
    expect(colors.sidebarRowSelected).toBe("#262626");
    expect(colors.sidebarBorder).toBe("#262626");
  });
});
