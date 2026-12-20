import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Platform, Pressable } from "react-native";
import Animated from "react-native-reanimated";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useHaloComposerButtonFeedback } from "./composerButtonFeedback.halo";
import { ComposerAttachmentPopover } from "./ComposerAttachmentPopover";
import { useComposerCamera } from "./ComposerCamera";

const MEDIA_MENU_ACTIONS: MenuAction[] = [
  { id: "camera", title: msg("Take Photo"), image: "camera" },
  { id: "photos", title: msg("Photo Library"), image: "photo" },
];
const FILES_MENU_ACTION: MenuAction = { id: "files", title: msg("Choose Files"), image: "folder" };
const SECRET_MENU_ACTION: MenuAction = { id: "secret", title: msg("Add Secret"), image: "lock" };

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  /** The button sits at the bottom of the screen, so its menu opens upward. */
  readonly opensUpward?: boolean;
  readonly supportsFiles?: boolean;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { camera, captureMedia } = useComposerCamera();
  const feedback = useHaloComposerButtonFeedback("attach");
  const label = props.children ? gt`Add image` : gt`Add attachment`;
  const supportsFiles = props.supportsFiles === true && props.onPickFiles !== undefined;
  const plus = (
    <Animated.View style={feedback.animatedStyle}>
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Animated.View>
  );
  if (Platform.OS === "ios" && props.opensUpward && !props.disabled) {
    return (
      <>
        {camera}
        <ComposerAttachmentPopover
          label={label}
          onTriggerPress={feedback.trigger}
          actions={[
            {
              id: "camera",
              title: props.supportsFiles ? gt`Take Photo or Video` : gt`Take Photo`,
              icon: "camera",
              pick: () => props.onPickMedia({ captureMedia }),
            },
            {
              id: "photos",
              title: gt`Photo Library`,
              icon: "photo",
              pick: () => props.onPickMedia("library"),
            },
            ...(supportsFiles && props.onPickFiles
              ? [
                  {
                    id: "files" as const,
                    title: gt`Choose Files`,
                    icon: "folder" as const,
                    pick: props.onPickFiles,
                  },
                ]
              : []),
            ...(props.onAddSecret
              ? [
                  {
                    id: "secret" as const,
                    title: gt`Add Secret`,
                    icon: "lock" as const,
                    pick: async () => props.onAddSecret?.(),
                  },
                ]
              : []),
          ]}
        >
          {props.children ?? plus}
        </ComposerAttachmentPopover>
      </>
    );
  }
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
      onPressIn={props.disabled ? undefined : feedback.trigger}
    >
      {plus}
    </Pressable>
  );

  const actions = [
    ...MEDIA_MENU_ACTIONS,
    ...(supportsFiles ? [FILES_MENU_ACTION] : []),
    ...(props.onAddSecret ? [SECRET_MENU_ACTION] : []),
  ];

  return (
    <>
      {camera}
      {props.disabled ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions.map((action) => ({
            ...action,
            title: m(
              action.id === "camera" && props.supportsFiles
                ? msg("Take Photo or Video")
                : action.title,
            ),
          }))}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ captureMedia });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            } else if (nativeEvent.event === "secret") {
              props.onAddSecret?.();
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
