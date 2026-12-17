import { useIsFocused } from "@react-navigation/native";
import { createContext, use, useContext, useEffect } from "react";
import { Animated as NativeAnimated, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  LIVE_DOTS_FRAMES,
  LIVE_DOTS_GRID_COLUMNS,
  LIVE_DOTS_STEP_MS,
  createSharedTicker,
} from "./live-activity-dots-steps";
import { HaloLiveDotsView, haloLiveDotsAvailable } from "./liveDotsView.halo";
import { readableModelAccent } from "./model-preset-switcher";

/** The working model's color; live indicators fall back to the app accent without one. */
export const LiveAccentColorContext = createContext<string | undefined>(undefined);

/** False under a hidden sidebar, so its dots stop the shared ticker while nobody can see them. */
export const LiveActivityVisibleContext = createContext(true);

const LIVE_DOT_SIZE = 3;
const LIVE_DOT_PITCH = 3.5;
const LIVE_DOTS_BOX = LIVE_DOT_SIZE + 2 * LIVE_DOT_PITCH;
const liveDotsFrame = new NativeAnimated.Value(0, { useNativeDriver: true });
const liveDotsTicker = createSharedTicker(LIVE_DOTS_STEP_MS, LIVE_DOTS_FRAMES.length, (frame) =>
  liveDotsFrame.setValue(frame),
);
const liveDotFrameIndexes = LIVE_DOTS_FRAMES.map((_, index) => index);
const liveDots = [0, 1, 2].map((dot) => {
  const cells = LIVE_DOTS_FRAMES.map((frame) => frame[dot]!);
  const x = cells.map((cell) => (cell % LIVE_DOTS_GRID_COLUMNS) * LIVE_DOT_PITCH);
  const y = cells.map((cell) => Math.floor(cell / LIVE_DOTS_GRID_COLUMNS) * LIVE_DOT_PITCH);
  return {
    id: `dot-${dot}`,
    moving: [
      {
        translateX: liveDotsFrame.interpolate({ inputRange: liveDotFrameIndexes, outputRange: x }),
      },
      {
        translateY: liveDotsFrame.interpolate({ inputRange: liveDotFrameIndexes, outputRange: y }),
      },
    ],
    still: [{ translateX: x[0]! }, { translateY: y[0]! }],
  };
});

export function LiveActivityDots(props: {
  readonly animate?: boolean;
  readonly color?: string;
  readonly size?: number;
}) {
  const appIsActive = useAppActive();
  const reducedMotion = useReduceMotionEnabled();
  const screenIsFocused = useIsFocused();
  const visible = use(LiveActivityVisibleContext);
  const contextColor = useContext(LiveAccentColorContext);
  const theme = useUniwindTheme();
  const modelColor = props.color ?? contextColor;
  const color = modelColor === undefined ? undefined : readableModelAccent(modelColor, theme, 3);
  const animate =
    props.animate !== false && visible && !reducedMotion && appIsActive && screenIsFocused;
  const size = props.size ?? 18;
  const native = haloLiveDotsAvailable();

  // Discrete hops on one shared native value: one coarse timer for every indicator, idle when hidden.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the shared dot ticker only while this fallback indicator is visible and animating
  useEffect(() => (animate && !native ? liveDotsTicker.retain() : undefined), [animate, native]);

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="items-center justify-center"
      style={{ width: size, height: size }}
    >
      {native ? (
        <HaloLiveDotsView
          animating={animate}
          style={{ width: size, height: size }}
          {...(color === undefined ? { colorClassName: "accent-adaptive-sky-600-400" } : { color })}
        />
      ) : (
        <HoppingDots animate={animate} color={color} />
      )}
    </View>
  );
}

function HoppingDots(props: { readonly animate: boolean; readonly color: string | undefined }) {
  const { animate, color } = props;
  return (
    <View style={{ width: LIVE_DOTS_BOX, height: LIVE_DOTS_BOX }}>
      {liveDots.map((dot) => (
        <NativeAnimated.View
          key={dot.id}
          className={cn(
            "absolute left-0 top-0 rounded-full",
            color === undefined && "bg-adaptive-sky-600-400",
          )}
          style={{
            width: LIVE_DOT_SIZE,
            height: LIVE_DOT_SIZE,
            ...(color === undefined ? {} : { backgroundColor: color }),
            transform: animate ? dot.moving : dot.still,
          }}
        />
      ))}
    </View>
  );
}

/** The live row's status line, in the working model's color like its dots unless `muted`. */
export function LiveActivityLabel(props: { readonly label: string; readonly muted?: boolean }) {
  const contextColor = useContext(LiveAccentColorContext);
  const color = props.muted === true ? undefined : contextColor;
  const theme = useUniwindTheme();
  return (
    <Text
      numberOfLines={1}
      className={cn("shrink text-md", color === undefined && "text-foreground-muted")}
      style={color === undefined ? undefined : { color: readableModelAccent(color, theme) }}
    >
      {props.label}
    </Text>
  );
}
