import { describe, expect, it } from "vite-plus/test";

import { resolveFloatingControlReservedWidth } from "./floatingWorkingCompanion.halo";

describe("resolveFloatingControlReservedWidth", () => {
  const base = {
    baseInset: 24,
    rowGap: 16,
    scrollButtonWidth: 44,
    showScrollToEnd: false,
    hasCapsule: true,
    hasCompanionPill: false,
    companionPillWidth: 140,
  };

  it("reserves only side inset when no companion pill or scroll button is shown", () => {
    expect(resolveFloatingControlReservedWidth(base)).toBe(24);
  });

  it("reserves companion pill width plus inter-pill gap when both pills sit side by side", () => {
    expect(resolveFloatingControlReservedWidth({ ...base, hasCompanionPill: true })).toBe(180);
  });

  it("reserves companion pill width without an extra inter-pill gap when shown alone", () => {
    expect(
      resolveFloatingControlReservedWidth({
        ...base,
        hasCapsule: false,
        hasCompanionPill: true,
      }),
    ).toBe(164);
  });

  it("includes the scroll-to-end button slot alongside both side-by-side pills", () => {
    expect(
      resolveFloatingControlReservedWidth({
        ...base,
        showScrollToEnd: true,
        hasCompanionPill: true,
      }),
    ).toBe(240);
  });
});
