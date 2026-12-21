import { describe, expect, it, onTestFinished } from "vite-plus/test";

import "../../index.css";
import "../../haloTheme.halo.css";
import { render } from "../../../test/render";
import { HaloProviderUpdatesBadge } from "./SidebarChrome";

function parseCssColorToRgb(color: string): [number, number, number] {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d canvas context unavailable");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r! / 255, g! / 255, b! / 255];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseCssColorToRgb(fg));
  const l2 = relativeLuminance(parseCssColorToRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("SidebarChromeFooter provider updates badge contrast", () => {
  it.each(["light", "dark"] as const)(
    "renders the pending provider updates count badge with WCAG AA contrast in %s mode",
    async (mode) => {
      const root = document.documentElement;
      const wasDark = root.classList.contains("dark");
      onTestFinished(() => {
        root.classList.toggle("dark", wasDark);
      });
      root.classList.toggle("dark", mode === "dark");
      await using screen = await render(<HaloProviderUpdatesBadge count={1} />);
      const badge = screen.container.querySelector<HTMLElement>(
        "[data-halo-provider-updates-badge]",
      );
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe("1");

      const styles = getComputedStyle(badge!);
      expect(contrastRatio(styles.color, styles.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
