import { useAtomValue } from "@effect/atom-react";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import type { Ref } from "react";
import { View, type ViewInstance } from "react-native";
import Animated, {
  FlipInEasyX,
  LayoutAnimationConfig,
  useReducedMotion,
  type SharedValue,
} from "react-native-reanimated";

import {
  CompactVoiceWaveform,
  ComposerDictationStartAction,
  VoiceActionButton,
} from "./ComposerDictationControl";
import { geminiVoiceRouteAtom } from "./geminiVoice.halo";

const FLIP_IN = FlipInEasyX.duration(220);

/** Gemini dictation records inside the draft row, so Send stays within reach. */
export function useInlineDictation(): boolean {
  return useAtomValue(geminiVoiceRouteAtom) !== null;
}

export function HaloComposerDictationAction({
  ref,
  ...props
}: {
  readonly ref?: Ref<ViewInstance>;
  readonly inline: boolean;
  readonly size?: "regular" | "large";
  readonly compact?: boolean;
  readonly state: VoiceInputState;
  readonly isAvailable: boolean;
  readonly disabled?: boolean;
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  // Android can drop the reduced-motion flip's final frame, leaving the button invisible.
  const reducedMotion = useReducedMotion();
  const start = (
    <ComposerDictationStartAction
      ref={ref}
      size={props.size}
      compact={props.compact}
      state={props.state}
      isAvailable={props.isAvailable}
      disabled={props.disabled}
      onStart={props.onStart}
      onCancel={props.onCancel}
    />
  );
  if (!props.inline) return start;
  if (!props.isAvailable) return null;

  const phase = props.state.phase;
  const mode =
    phase === "idle" || phase === "error" ? "mic" : phase === "recording" ? "stop" : "busy";

  return (
    <LayoutAnimationConfig skipEntering>
      <Animated.View key={mode} entering={reducedMotion ? undefined : FLIP_IN}>
        {mode === "mic" ? (
          start
        ) : mode === "stop" ? (
          <View className="flex-row items-center">
            <CompactVoiceWaveform audioLevels={props.audioLevels} />
            <VoiceActionButton
              ref={ref}
              size={props.size}
              compact={props.compact}
              accessibilityLabel={gt`Stop dictation`}
              icon="stop.fill"
              onPress={props.onStop}
            />
          </View>
        ) : (
          <VoiceActionButton
            ref={ref}
            size={props.size}
            compact={props.compact}
            accessibilityLabel={
              phase === "preparing"
                ? gt`Preparing voice input`
                : gt({ context: "voice input status" })`Transcribing`
            }
            icon="mic"
            loading
            disabled
            onPress={() => {}}
          />
        )}
      </Animated.View>
    </LayoutAnimationConfig>
  );
}
