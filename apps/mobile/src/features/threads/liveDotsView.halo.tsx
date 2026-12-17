import { createElement, type ComponentType } from "react";
import { Platform, type ViewProps } from "react-native";
import { withUniwind } from "uniwind";

import { themeColorToNativeColor } from "../../lib/mobileTheme";

interface HaloLiveDotsNativeProps extends ViewProps {
  readonly color?: string;
  readonly animating: boolean;
}

let resolvedLiveDotsView: ComponentType<HaloLiveDotsNativeProps> | null | undefined;

function resolveLiveDotsView(): ComponentType<HaloLiveDotsNativeProps> | null {
  if (resolvedLiveDotsView !== undefined) return resolvedLiveDotsView;
  resolvedLiveDotsView = null;
  if (Platform.OS !== "ios") return null;
  try {
    const expo = require("expo") as typeof import("expo");
    const module = expo.requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly HaloNativeControls_LiveDots?: unknown };
    }>("HaloNativeControls");
    if (module?.ViewPrototypes?.HaloNativeControls_LiveDots) {
      resolvedLiveDotsView = expo.requireNativeView<HaloLiveDotsNativeProps>(
        "HaloNativeControls",
        "LiveDots",
      );
    }
  } catch {
    resolvedLiveDotsView = null;
  }
  return resolvedLiveDotsView;
}

export function haloLiveDotsAvailable(): boolean {
  return resolveLiveDotsView() !== null;
}

function LiveDotsHost(props: HaloLiveDotsNativeProps) {
  const NativeLiveDots = resolveLiveDotsView();
  if (NativeLiveDots === null) return null;
  const { color, ...rest } = props;
  return createElement(NativeLiveDots, {
    ...rest,
    ...(color === undefined ? {} : { color: themeColorToNativeColor(color) }),
  });
}

/** Claude-style morphing dots drawn by Core Animation; check `haloLiveDotsAvailable` first. */
export const HaloLiveDotsView = withUniwind(LiveDotsHost, {
  color: { fromClassName: "colorClassName", styleProperty: "accentColor" },
});
