import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Platform: { OS: "ios", isPad: false } }));
vi.mock("react-native-keyboard-controller", () => ({
  useReanimatedKeyboardAnimation: () => ({ progress: { value: 0 } }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View" },
  useAnimatedStyle: () => ({}),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../../components/ComposerSurface", () => ({ useComposerBottomInset: () => 34 }));
vi.mock("../../native/native-layout-metrics", () => ({ useNativeLayoutMetrics: () => null }));
vi.mock("../layout/workspace/HaloPhoneTabBar", () => ({ HaloPhoneTabBar: () => null }));

const { haloChatComposerBottomInset } = await import("./chatPhoneTabBar.halo");

describe("haloChatComposerBottomInset", () => {
  it("keeps the base inset when the iPhone bottom tab bar is not shown", () => {
    expect(
      haloChatComposerBottomInset({
        baseInset: 34,
        bottomSafeArea: 34,
        showPhoneTabBar: false,
      }),
    ).toBe(34);
  });

  it("reserves the full iPhone tab bar height on Face ID and home-button devices", () => {
    expect(
      haloChatComposerBottomInset({
        baseInset: 34,
        bottomSafeArea: 34,
        showPhoneTabBar: true,
      }),
    ).toBe(70);
    expect(
      haloChatComposerBottomInset({
        baseInset: 12,
        bottomSafeArea: 0,
        showPhoneTabBar: true,
      }),
    ).toBe(56);
  });

  it("never shrinks below an already larger base inset", () => {
    expect(
      haloChatComposerBottomInset({
        baseInset: 88,
        bottomSafeArea: 34,
        showPhoneTabBar: true,
      }),
    ).toBe(88);
  });
});
