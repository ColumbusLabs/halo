import { describe, expect, it } from "vite-plus/test";

import { haloComposerOverlayInset } from "./composerOverlayInset.halo";

describe("haloComposerOverlayInset", () => {
  it("covers the whole overlay before the composer reports its row height", () => {
    expect(
      haloComposerOverlayInset({ overlayHeight: 132, rowHeight: 80, animatedRowHeight: 0 }),
    ).toBe(132);
  });

  it("leads the measured overlay while the row grows", () => {
    expect(
      haloComposerOverlayInset({ overlayHeight: 132, rowHeight: 80, animatedRowHeight: 104 }),
    ).toBe(156);
  });

  it("leads the measured overlay while the row shrinks", () => {
    expect(
      haloComposerOverlayInset({ overlayHeight: 156, rowHeight: 104, animatedRowHeight: 80 }),
    ).toBe(132);
  });

  it("matches the overlay once the row settles", () => {
    expect(
      haloComposerOverlayInset({ overlayHeight: 132, rowHeight: 80, animatedRowHeight: 80 }),
    ).toBe(132);
  });

  it("uses the overlay alone when the row cannot be measured", () => {
    expect(
      haloComposerOverlayInset({ overlayHeight: 132, rowHeight: null, animatedRowHeight: 80 }),
    ).toBe(132);
  });
});
