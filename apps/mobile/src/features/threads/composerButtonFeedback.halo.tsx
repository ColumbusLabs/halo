import {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { runHaloButtonFeedback } from "../../lib/haloButtonFeedback.halo";

type HaloComposerButtonKind =
  | "attach"
  | "model"
  | "agents"
  | "runtime"
  | "mic"
  | "send"
  | "stop"
  | "resume";

const SETTLE_SPRING = { damping: 16, stiffness: 320, mass: 0.7 } as const;
const PRESS_TIMING = { duration: 65, easing: Easing.out(Easing.quad) } as const;
const RELEASE_TIMING = { duration: 90, easing: Easing.out(Easing.cubic) } as const;

export function useHaloComposerButtonFeedback(kind: HaloComposerButtonKind) {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const rotation = useSharedValue(0);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
      { rotate: `${rotation.value}deg` },
    ],
  }));

  const trigger = () => {
    runHaloButtonFeedback(reducedMotion, () => {
      switch (kind) {
        case "attach":
          rotation.set(
            withSequence(
              withTiming(45, { duration: 95, easing: Easing.out(Easing.cubic) }),
              withSpring(0, SETTLE_SPRING),
            ),
          );
          scale.set(withSequence(withTiming(0.9, PRESS_TIMING), withSpring(1, SETTLE_SPRING)));
          break;
        case "model":
          scale.set(
            withSequence(
              withTiming(0.95, PRESS_TIMING),
              withTiming(1.02, RELEASE_TIMING),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "agents":
          scale.set(
            withSequence(
              withTiming(0.9, PRESS_TIMING),
              withTiming(1.05, RELEASE_TIMING),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "runtime":
          rotation.set(withSequence(withTiming(-6, PRESS_TIMING), withSpring(0, SETTLE_SPRING)));
          scale.set(withSequence(withTiming(0.9, PRESS_TIMING), withSpring(1, SETTLE_SPRING)));
          break;
        case "mic":
          scale.set(
            withSequence(
              withTiming(1.12, { duration: 85, easing: Easing.out(Easing.cubic) }),
              withTiming(0.96, { duration: 80, easing: Easing.out(Easing.quad) }),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "send":
          translateY.set(
            withSequence(
              withTiming(-3, { duration: 85, easing: Easing.out(Easing.cubic) }),
              withSpring(0, SETTLE_SPRING),
            ),
          );
          scale.set(
            withSequence(
              withTiming(0.92, PRESS_TIMING),
              withTiming(1.04, RELEASE_TIMING),
              withSpring(1, SETTLE_SPRING),
            ),
          );
          break;
        case "stop":
          scale.set(withSequence(withTiming(0.88, PRESS_TIMING), withSpring(1, SETTLE_SPRING)));
          break;
        case "resume":
          translateX.set(
            withSequence(
              withTiming(2.5, { duration: 85, easing: Easing.out(Easing.cubic) }),
              withSpring(0, SETTLE_SPRING),
            ),
          );
          scale.set(withSequence(withTiming(0.93, PRESS_TIMING), withSpring(1, SETTLE_SPRING)));
          break;
      }
    });
  };

  return { animatedStyle, trigger };
}
