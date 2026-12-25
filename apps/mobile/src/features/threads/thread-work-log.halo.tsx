// Halo's work-log row additions. thread-work-log.tsx keeps only the hook-ups, so the daily
// upstream sync rarely conflicts there. Keep this module free of imports from thread-work-log.
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
  type ColorValue,
  type LayoutChangeEvent,
  Pressable,
  View,
  type ViewInstance,
} from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { isReasoningTallEnoughToCollapse } from "./reasoningCollapse.halo";

/**
 * Halo shows a tool group's only call as a plain feed row, and a second call turns that row into a
 * nested list. Calls under a run fold (`work-detail:`) always keep a row each.
 */
export function isHaloWorkGroupRow(feedRowId: string): boolean {
  return feedRowId.startsWith("work-details:");
}

export function HaloCopyErrorButton(props: {
  readonly iconColor: ColorValue;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Copy error`}
      hitSlop={10}
      onPress={props.onPress}
      className="size-7 items-center justify-center rounded-md active:bg-subtle"
    >
      <SymbolView name="doc.on.doc" size={13} tintColor={props.iconColor} type="monochrome" />
    </Pressable>
  );
}

/** The copy button under an expanded tool row's details. */
export function HaloCopyOutputButton(props: {
  readonly copied: boolean;
  readonly disabled: boolean;
  readonly iconColor: ColorValue;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <View className="mt-1.5 flex-row justify-end">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.copied ? gt`Copied` : gt`Copy output`}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        hitSlop={8}
        onPress={props.onPress}
        className={cn(
          "flex-row items-center gap-1 rounded-md px-2 py-1 active:bg-subtle",
          props.disabled && "opacity-40",
        )}
      >
        <SymbolView
          name={props.copied ? "checkmark" : "doc.on.doc"}
          size={12}
          tintColor={props.iconColor}
          type="monochrome"
        />
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {props.copied ? gt`Copied` : gt`Copy`}
        </Text>
      </Pressable>
    </View>
  );
}

/** Wraps an inline expanded reasoning block and adds a bottom collapse button when tall. */
export function HaloCollapsibleReasoningBody(props: {
  readonly iconColor: ColorValue;
  readonly onCollapse?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const contentRef = useRef<ViewInstance>(null);
  const [tallEnough, setTallEnough] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures initial reasoning height before paint to avoid flashing the collapse control
  useLayoutEffect(() => {
    const height = contentRef.current?.getBoundingClientRect().height;
    if (height !== undefined) setTallEnough(isReasoningTallEnoughToCollapse(height));
  }, []);

  return (
    <View className="ml-1 border-l border-border py-1 pl-3">
      <View
        ref={contentRef}
        onLayout={(event: LayoutChangeEvent) => {
          setTallEnough(isReasoningTallEnoughToCollapse(event.nativeEvent.layout.height));
        }}
      >
        {props.children}
      </View>
      {props.onCollapse && tallEnough ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Hide thinking`}
          accessibilityHint={gt`Double tap to hide thought process.`}
          hitSlop={8}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onCollapse?.();
          }}
          className="mt-1.5 self-start flex-row items-center gap-1.5 py-1.5 active:opacity-70"
        >
          <Text className="font-t3-medium text-xs text-foreground-muted">{gt`Hide thinking`}</Text>
          <SymbolView name="chevron.up" size={10} tintColor={props.iconColor} type="monochrome" />
        </Pressable>
      ) : null}
    </View>
  );
}
