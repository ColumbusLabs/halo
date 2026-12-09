// Halo's Usage limits sheet: one detent sized to its cards that one downward swipe dismisses, and
// which freezes the chat first.
import { createElement, useState, type ComponentType } from "react";
import { Platform, useWindowDimensions, type ViewProps } from "react-native";

import { sheetRoute } from "../layout/route-options";

export const HALO_USAGE_LIMITS_SHEET_ROUTE = sheetRoute({ detent: "full" });

// The native sheet bar: grabber plus the title row with its glass close button.
const SHEET_BAR_HEIGHT = 62;
const SHEET_BOTTOM_CLEARANCE = 4;

interface HaloSheetFitNativeProps extends ViewProps {
  readonly contentHeight: number;
  readonly bottomPadding?: number;
}

let resolvedSheetFitView: ComponentType<HaloSheetFitNativeProps> | null | undefined;

function resolveSheetFitView(): ComponentType<HaloSheetFitNativeProps> | null {
  if (resolvedSheetFitView !== undefined) return resolvedSheetFitView;
  if (Platform.OS !== "ios") {
    resolvedSheetFitView = null;
    return null;
  }
  try {
    const expo = require("expo") as typeof import("expo");
    const module = expo.requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly HaloNativeControls_SheetFit?: unknown };
    }>("HaloNativeControls");
    if (!module?.ViewPrototypes?.HaloNativeControls_SheetFit) {
      resolvedSheetFitView = null;
      return null;
    }
    resolvedSheetFitView = expo.requireNativeView<HaloSheetFitNativeProps>(
      "HaloNativeControls",
      "SheetFit",
    );
  } catch {
    resolvedSheetFitView = null;
  }
  return resolvedSheetFitView;
}

const SHEET_FIT_HIDDEN_STYLE = {
  position: "absolute",
  width: 0,
  height: 0,
} as const;

export function HaloUsageLimitsSheetFit(props: {
  readonly contentHeight: number | null;
  readonly bottomPadding?: number;
}) {
  const SheetFit = resolveSheetFitView();
  if (!SheetFit || props.contentHeight === null || props.contentHeight <= 0) return null;
  return createElement(SheetFit, {
    contentHeight: props.contentHeight,
    ...(props.bottomPadding !== undefined ? { bottomPadding: props.bottomPadding } : undefined),
    pointerEvents: "none",
    style: SHEET_FIT_HIDDEN_STYLE,
  });
}

/**
 * Fallback detent sizing when the native SheetFit view is unavailable: iOS sizes a fraction detent
 * against the window between the top and bottom safe areas, and adds the home indicator inset
 * itself. Content taller than the available sheet height keeps the full detent.
 */
export function usageLimitsSheetDetents(input: {
  readonly contentHeight: number | null;
  readonly windowHeight: number;
  readonly topInset: number;
  readonly bottomInset: number;
}): number[] {
  const maxHeight = input.windowHeight - input.topInset - input.bottomInset;
  if (input.contentHeight === null || maxHeight <= 0) return [1];
  const fit = (SHEET_BAR_HEIGHT + input.contentHeight + SHEET_BOTTOM_CLEARANCE) / maxHeight;
  return fit >= 1 ? [1] : [Math.max(fit, 0.2)];
}

/** The content reports its height; until then the route's full detent holds. */
export function useUsageLimitsSheetFit(insets: { readonly top: number; readonly bottom: number }) {
  const { height: windowHeight } = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const hasNativeSheetFit = resolveSheetFitView() !== null;
  return {
    contentHeight,
    options:
      Platform.OS === "ios" && !hasNativeSheetFit
        ? {
            sheetAllowedDetents: usageLimitsSheetDetents({
              contentHeight,
              windowHeight,
              topInset: insets.top,
              bottomInset: insets.bottom,
            }),
          }
        : undefined,
    onContentSizeChange: (_width: number, height: number) => setContentHeight(height),
  };
}

const ROUTE_NAME = "ThreadUsageLimits";
const openingListeners = new Set<() => void>();

export function subscribeUsageLimitsSheetOpening(listener: () => void): () => void {
  openingListeners.add(listener);
  return () => {
    openingListeners.delete(listener);
  };
}

interface UsageLimitsNavigation {
  readonly getState?: () =>
    | {
        readonly index?: number;
        readonly routes?: ReadonlyArray<{ readonly name?: string }>;
      }
    | undefined;
  readonly navigate: (name: typeof ROUTE_NAME) => void;
}

/** Listeners run before navigating so the chat freezes before UIKit hides the keyboard. */
export function openUsageLimitsQuickSheet(navigation: UsageLimitsNavigation): void {
  const state = navigation.getState?.();
  const routes = state?.routes ?? [];
  const top = routes[state?.index ?? routes.length - 1];
  if (top?.name === ROUTE_NAME) return;
  for (const listener of openingListeners) listener();
  navigation.navigate(ROUTE_NAME);
}

/** No bounce on iOS so a downward drag on content that fits goes straight to the sheet dismiss. */
export function usageLimitsSheetScrollProps(platformOS: string) {
  return platformOS === "ios"
    ? { alwaysBounceVertical: false, nestedScrollEnabled: false }
    : { nestedScrollEnabled: platformOS === "android" };
}
