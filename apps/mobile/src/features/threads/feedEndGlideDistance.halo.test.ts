import { describe, expect, it } from "vite-plus/test";

import { feedGlideShift } from "./feedEndGlideDistance.halo";

const viewport = { viewportHeight: 874, insetBottom: 120, maxShift: 96 };

describe("feedGlideShift", () => {
  it("glides the snap the list makes to follow a line added at its end", () => {
    expect(
      feedGlideShift({
        previous: { offset: 1_225, contentHeight: 1_979 },
        next: { offset: 1_246, contentHeight: 2_000 },
        ...viewport,
      }),
    ).toBe(21);
  });

  it("cancels the snap back while a sent message holds the top and its end space shrinks", () => {
    // Measured on iOS: a line lands, the list snaps 21 pt toward the end, then the end space
    // shrinks and the offset returns. Both moves glide away, so the reply holds still.
    const grow = feedGlideShift({
      previous: { offset: -116, contentHeight: 196 },
      next: { offset: -95, contentHeight: 217 },
      viewportHeight: 874,
      insetBottom: 562,
      maxShift: 96,
    });
    const settle = feedGlideShift({
      previous: { offset: -95, contentHeight: 217 },
      next: { offset: -116, contentHeight: 217 },
      viewportHeight: 874,
      insetBottom: 537,
      maxShift: 96,
    });
    expect(grow).toBe(21);
    expect(settle).toBe(-21);
  });

  it("keeps gliding through rapid multi-line bursts while already gliding within maxShift of the end", () => {
    expect(
      feedGlideShift({
        previous: { offset: 1_204, contentHeight: 2_000 },
        next: { offset: 1_225, contentHeight: 2_021 },
        ...viewport,
        gliding: true,
      }),
    ).toBe(21);
  });

  it("does not start a new glide from rest for an offset change above the end", () => {
    expect(
      feedGlideShift({
        previous: { offset: 1_160, contentHeight: 2_000 },
        next: { offset: 1_181, contentHeight: 2_000 },
        ...viewport,
        gliding: false,
      }),
    ).toBe(0);
  });

  it("leaves a reader above the end alone", () => {
    expect(
      feedGlideShift({
        previous: { offset: 400, contentHeight: 2_000 },
        next: { offset: 450, contentHeight: 2_050 },
        ...viewport,
      }),
    ).toBe(0);
  });

  it("keeps jumps longer than the glide, such as a jump to a message", () => {
    expect(
      feedGlideShift({
        previous: { offset: 800, contentHeight: 2_000 },
        next: { offset: 1_246, contentHeight: 2_000 },
        ...viewport,
      }),
    ).toBe(0);
  });

  it("waits for a first sample and ignores events that did not move", () => {
    const next = { offset: 1_246, contentHeight: 2_000 };
    expect(feedGlideShift({ previous: null, next, ...viewport })).toBe(0);
    expect(feedGlideShift({ previous: next, next, ...viewport })).toBe(0);
  });
});
