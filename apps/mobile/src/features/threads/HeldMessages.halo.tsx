import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  editableHeldText,
  editHeldText,
  heldMessageStatus,
  heldMessageTitle,
  heldReplies,
  type EnvironmentHeldMessage,
} from "@t3tools/client-runtime/state/haloSendLater";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { useProjects } from "../../state/entities";
import { changeHeldMessage, heldAtom, heldNewChatsAtom } from "../../state/haloSendLater.halo";
import { SendLaterTimeSheet, useFormatTime } from "./SendLaterMenu.halo";

/** New chats waiting for their time, above the chat list. */
export function ScheduledChats(props: { readonly phoneDrawer?: boolean }) {
  const held = useAtomValue(heldNewChatsAtom);
  if (held.length === 0) return null;
  return (
    <View>
      <Text
        className={cn(
          "px-3 font-t3-medium text-drawer-foreground-muted",
          props.phoneDrawer ? "pb-1.5 pt-3 text-base" : "pb-1 pt-2 text-xs",
        )}
      >
        <T>Scheduled</T>
      </Text>
      {held.map((item) => (
        <HeldMessageRow key={item.id} held={item} phoneDrawer={props.phoneDrawer} />
      ))}
    </View>
  );
}

/** Replies waiting for their time, above their own chat's message box. */
export function ScheduledReplies(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const held = heldReplies(useAtomValue(heldAtom(props.environmentId)), props.threadId);
  if (held.length === 0) return null;
  return (
    <View className="bg-thread-canvas px-2 py-1">
      {held.map((item) => (
        <HeldMessageRow key={item.id} held={item} />
      ))}
    </View>
  );
}

function HeldMessageRow(props: {
  readonly held: EnvironmentHeldMessage;
  readonly phoneDrawer?: boolean;
}) {
  const { held } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const formatTime = useFormatTime();
  const now = useNowMinuteMs();
  const projects = useProjects();
  const [open, setOpen] = useState<"text" | "time" | null>(null);
  const title = heldMessageTitle(held);
  const status = heldMessageStatus(held, new Date(now), formatTime, m, locale);
  const project = held.startsThread
    ? projects.find(
        ({ environmentId, id }) => environmentId === held.environmentId && id === held.projectId,
      )
    : undefined;
  const detail = held.error ?? (project && !project.isScratch ? project.title : null);
  const failed = held.status === "failed";
  const change = (action: Parameters<typeof changeHeldMessage>[1]) =>
    void changeHeldMessage(held.environmentId, action);
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        detail === null ? `${title}, ${status}` : `${title}, ${status}, ${detail}`
      }
      accessibilityHint={gt`Opens choices to edit, move, send or cancel it`}
      className={cn(
        "flex-row items-center gap-3 px-3 py-2 active:opacity-60",
        props.phoneDrawer ? "min-h-[52px]" : "min-h-11",
      )}
    >
      <SymbolView
        name={failed ? "exclamationmark.circle" : "clock"}
        size={props.phoneDrawer ? 17 : 15}
        tintColorClassName={failed ? "accent-danger-foreground" : "accent-foreground-muted"}
      />
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={1}
          className={cn("text-foreground", props.phoneDrawer ? "text-lg" : "text-base")}
        >
          {title}
        </Text>
        <Text
          numberOfLines={failed ? 2 : 1}
          className={cn("text-sm", failed ? "text-danger-foreground" : "text-foreground-muted")}
        >
          {detail === null ? status : `${status} · ${detail}`}
        </Text>
      </View>
    </Pressable>
  );
  // Once it is going out there is nothing left to change.
  if (held.status === "sending") return row;
  return (
    <View collapsable={false}>
      <Menu
        title={title}
        actions={[
          { id: "send-now", title: failed ? gt`Try again` : gt`Send now`, image: "arrow.up" },
          { id: "time", title: gt`Change time`, image: "clock" },
          { id: "text", title: gt`Edit message`, image: "pencil" },
          {
            id: "cancel",
            title: gt`Cancel message`,
            image: "trash",
            attributes: { destructive: true },
          },
        ]}
        onPressAction={({ nativeEvent }) => {
          const { event } = nativeEvent;
          if (event === "text" || event === "time") setOpen(event);
          if (event === "send-now" || event === "cancel") change({ type: event, id: held.id });
        }}
      >
        {row}
      </Menu>
      {open === "time" ? (
        <SendLaterTimeSheet
          // A time that has passed would only be refused.
          initialDate={Date.parse(held.runAt) > now ? new Date(held.runAt) : undefined}
          onClose={() => setOpen(null)}
          onPick={(runAt) => change({ type: "edit", id: held.id, runAt })}
        />
      ) : null}
      {open === "text" ? <HeldTextSheet held={held} onClose={() => setOpen(null)} /> : null}
    </View>
  );
}

function HeldTextSheet(props: {
  readonly held: EnvironmentHeldMessage;
  readonly onClose: () => void;
}) {
  const { held } = props;
  const gt = useGT();
  const m = useMessages();
  const [text, setText] = useState(() => editableHeldText(held.text));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const edit = editHeldText(held, text, m);
    if (edit === null) return props.onClose();
    setSaving(true);
    const saved = await changeHeldMessage(held.environmentId, edit);
    setSaving(false);
    if (saved) props.onClose();
  };
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView style={{ flex: 1 }}>
            <SheetHeader
              presentation="inline"
              title={gt`Edit message`}
              onCancel={props.onClose}
              confirm={{
                label: gt`Save`,
                disabled: text.trim().length === 0 && held.attachmentNames.length === 0,
                loading: saving,
                onPress: () => void save(),
              }}
            />
            <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
              <AppTextInput
                multiline
                autoFocus
                accessibilityLabel={gt`Message`}
                className="m-4 flex-1"
                style={{ textAlignVertical: "top" }}
                value={text}
                onChangeText={setText}
                editable={!saving}
              />
            </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
