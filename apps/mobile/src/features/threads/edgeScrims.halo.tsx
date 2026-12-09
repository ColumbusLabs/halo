import { useId } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

// oxlint-disable-next-line t3code/no-mobile-uniwind-theme-escape-hatches -- SVG gradient Stop requires a resolved theme color string.
import { useUniwindTheme } from "../../lib/useUniwindTheme";

type ScrimSurfaceToken = "--color-screen" | "--color-drawer";

const DEFAULT_BOTTOM_TOP_BLEED = 28;

export function HaloTopEdgeScrim(props: {
  readonly height: number;
  readonly surfaceToken?: ScrimSurfaceToken;
}) {
  const surfaceColor = String(useUniwindTheme()[props.surfaceToken ?? "--color-screen"]);
  const gradientId = `halo-top-edge-scrim-${useId().replaceAll(":", "")}`;
  if (props.height <= 0) {
    return null;
  }
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: props.height,
      }}
    >
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={surfaceColor} stopOpacity={0.96} />
            <Stop offset="38%" stopColor={surfaceColor} stopOpacity={0.74} />
            <Stop offset="72%" stopColor={surfaceColor} stopOpacity={0.3} />
            <Stop offset="100%" stopColor={surfaceColor} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

export function HaloBottomEdgeScrim(props: {
  readonly bottomBleed: number;
  readonly leftBleed?: number;
  readonly rightBleed?: number;
  readonly topBleed?: number;
  readonly surfaceToken?: ScrimSurfaceToken;
}) {
  const surfaceColor = String(useUniwindTheme()[props.surfaceToken ?? "--color-screen"]);
  const gradientId = `halo-bottom-edge-scrim-${useId().replaceAll(":", "")}`;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        left: -(props.leftBleed ?? 0),
        right: -(props.rightBleed ?? 0),
        top: -(props.topBleed ?? DEFAULT_BOTTOM_TOP_BLEED),
        bottom: -props.bottomBleed,
      }}
    >
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={surfaceColor} stopOpacity={0} />
            <Stop offset="25%" stopColor={surfaceColor} stopOpacity={0.25} />
            <Stop offset="55%" stopColor={surfaceColor} stopOpacity={0.65} />
            <Stop offset="78%" stopColor={surfaceColor} stopOpacity={0.9} />
            <Stop offset="92%" stopColor={surfaceColor} stopOpacity={0.98} />
            <Stop offset="100%" stopColor={surfaceColor} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}
