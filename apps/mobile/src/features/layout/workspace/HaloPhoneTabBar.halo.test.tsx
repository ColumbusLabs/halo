import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  mocks: {
    pendingCount: 0,
    selectTab: vi.fn(),
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({
    children,
    className,
    accessibilityElementsHidden,
  }: {
    children?: ReactNode;
    className?: string;
    accessibilityElementsHidden?: boolean;
  }) => (
    <div className={className} data-a11y-hidden={accessibilityElementsHidden ? "true" : undefined}>
      {children}
    </div>
  ),
  Pressable: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children, className }: { children?: ReactNode; className?: string }) => (
      <div className={className}>{children}</div>
    ),
  },
  Easing: { out: () => () => 0, quad: () => 0, cubic: () => 0 },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (initial: number) => ({ value: initial, set: () => {} }),
  withSequence: () => 0,
  withSpring: () => 0,
  withTiming: () => 0,
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  LinearGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => mocks.pendingCount,
}));
vi.mock("../../../lib/haloButtonFeedback.halo", () => ({
  runHaloButtonFeedback: () => {},
}));
vi.mock("../../../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => ({ "--color-drawer": "#000", "--color-screen": "#000" }),
}));
vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: unknown }) => <span data-symbol={String(name)} />,
}));
vi.mock("../../../state/preferences", () => ({
  mobilePreferencesAtom: {},
}));
vi.mock("../../settings/haloProviderUpdatesAtom.halo", () => ({
  pendingHaloProviderUpdateCountAtom: { label: "halo-pending-provider-update-count" },
}));
vi.mock("./useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => mocks.selectTab,
}));
vi.mock("./WorkspaceTabsContext", () => ({
  useWorkspaceTabsSelector: (selector: (state: { selectedTab: string }) => unknown) =>
    selector({ selectedTab: "threads" }),
  useWorkspaceTabControls: () => ({ settingsOpen: false }),
}));

import { HaloPhoneTabBar } from "./HaloPhoneTabBar";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.pendingCount = 0;
  mocks.selectTab.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("HaloPhoneTabBar", () => {
  it("omits notification dot when pending provider updates is 0", () => {
    mocks.pendingCount = 0;
    act(() => root.render(<HaloPhoneTabBar showBackdrop={false} />));

    const settingsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Settings"]',
    );
    expect(settingsButton).not.toBeNull();
    expect(settingsButton?.querySelector('[data-a11y-hidden="true"]')).toBeNull();
  });

  it("renders notification dot and update-count accessibility label on Settings tab when pending updates > 0", () => {
    mocks.pendingCount = 2;
    act(() => root.render(<HaloPhoneTabBar showBackdrop={false} />));

    const settingsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Settings, 2 provider updates available"]',
    );
    expect(settingsButton).not.toBeNull();
    const dot = settingsButton?.querySelector<HTMLDivElement>('[data-a11y-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot?.className).toContain("bg-primary");
  });
});
