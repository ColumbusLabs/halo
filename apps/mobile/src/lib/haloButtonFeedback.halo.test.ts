import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hapticsMock = vi.hoisted(() => ({
  ImpactFeedbackStyle: {
    Soft: "soft" as string | undefined,
  },
  impactAsync: vi.fn() as ReturnType<typeof vi.fn> | undefined,
}));

vi.mock("expo-haptics", () => hapticsMock);

import { runHaloButtonFeedback, triggerSoftHaptic } from "./haloButtonFeedback.halo";

describe("haloButtonFeedback", () => {
  beforeEach(() => {
    hapticsMock.ImpactFeedbackStyle.Soft = "soft";
    hapticsMock.impactAsync = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("triggers soft impact haptics", () => {
    triggerSoftHaptic();
    expect(hapticsMock.impactAsync).toHaveBeenCalledOnce();
    expect(hapticsMock.impactAsync).toHaveBeenCalledWith("soft");
  });

  it("swallows rejected haptic promises without throwing", async () => {
    hapticsMock.impactAsync = vi.fn().mockRejectedValueOnce(new Error("haptics unavailable"));
    expect(() => triggerSoftHaptic()).not.toThrow();
    await Promise.resolve();
  });

  it("swallows synchronous throws when native haptics are unavailable", () => {
    hapticsMock.impactAsync = vi.fn(() => {
      throw new Error("not supported");
    });
    expect(() => triggerSoftHaptic()).not.toThrow();
  });

  it("no-ops safely when impactAsync is missing", () => {
    hapticsMock.impactAsync = undefined;
    expect(() => triggerSoftHaptic()).not.toThrow();
  });

  it("runs both haptics and one-shot motion when reduced motion is off", () => {
    const animate = vi.fn();
    runHaloButtonFeedback(false, animate);
    expect(hapticsMock.impactAsync).toHaveBeenCalledWith("soft");
    expect(animate).toHaveBeenCalledOnce();
  });

  it("still fires soft haptics but skips visual motion when reduced motion is enabled", () => {
    const animate = vi.fn();
    runHaloButtonFeedback(true, animate);
    expect(hapticsMock.impactAsync).toHaveBeenCalledWith("soft");
    expect(animate).not.toHaveBeenCalled();
  });
});
