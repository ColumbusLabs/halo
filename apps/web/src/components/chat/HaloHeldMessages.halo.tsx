import { useAtomValue } from "@effect/atom-react";
import {
  editableHeldText,
  editHeldText,
  heldMessageStatus,
  heldMessageTitle,
  heldReplies,
  type EnvironmentHeldMessage,
} from "@t3tools/client-runtime/state/haloSendLater";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, ClockIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { changeHeldMessage, heldAtom, heldNewChatsAtom } from "../../state/haloSendLater.halo";
import { formatShortTimestamp } from "../../timestampFormat";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { ComposerBanner } from "./ComposerBanner";

/** New chats waiting for their time, above the sidebar's chats. */
export function HaloScheduledChats() {
  const held = useAtomValue(heldNewChatsAtom);
  if (held.length === 0) return null;
  return (
    <>
      <li
        data-thread-selection-safe
        data-testid="halo-sidebar-scheduled"
        className="flex h-8 list-none items-center px-2.5 text-sm font-normal text-sidebar-muted-foreground"
      >
        <T>Scheduled</T>
      </li>
      {held.map((item) => (
        <li key={item.id} data-thread-selection-safe className="list-none">
          <HeldMessageRow held={item} className="h-8 hover:bg-sidebar-row-hover" />
        </li>
      ))}
    </>
  );
}

/** Replies waiting for their time, above their own chat's composer. */
export function HaloScheduledReplies(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const held = heldReplies(useAtomValue(heldAtom(props.environmentId)), props.threadId);
  if (held.length === 0) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info">
        <ul data-testid="halo-scheduled-replies" className="p-1">
          {held.map((item) => (
            <li key={item.id}>
              <HeldMessageRow held={item} className="h-8 hover:bg-accent" />
            </li>
          ))}
        </ul>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function HeldMessageRow(props: {
  readonly held: EnvironmentHeldMessage;
  readonly className: string;
}) {
  const { held } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  const [editing, setEditing] = useState(false);
  const title = heldMessageTitle(held);
  const failed = held.status === "failed";
  const status = heldMessageStatus(
    held,
    new Date(Date.parse(`${nowMinute}Z`)),
    (date) => formatShortTimestamp(date.toISOString(), timestampFormat),
    m,
    locale,
  );
  const change = (action: Parameters<typeof changeHeldMessage>[1]) =>
    void changeHeldMessage(held.environmentId, action);
  const changeTime = async () => {
    const at = Date.parse(held.runAt);
    const picked = await requestCustomSnooze({
      for: "send-later",
      // A time that has passed would only be refused.
      ...(at > Date.now() ? { initial: new Date(at) } : {}),
    });
    if (picked) change({ type: "edit", id: held.id, runAt: picked.snoozedUntil });
  };
  const Icon = failed ? CircleAlertIcon : ClockIcon;
  return (
    <>
      <Menu>
        <MenuTrigger
          // Once it is going out there is nothing left to change.
          disabled={held.status === "sending"}
          title={held.error ?? undefined}
          render={
            <button
              type="button"
              className={cn(
                "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default",
                props.className,
              )}
            />
          }
        >
          <Icon
            aria-hidden
            className={cn("size-4 shrink-0", failed ? "text-destructive" : "text-muted-foreground")}
          />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {status}
          </span>
        </MenuTrigger>
        <MenuPopup align="start">
          {held.error === null ? null : (
            <>
              <p className="max-w-72 px-2 py-1 text-destructive text-sm">{held.error}</p>
              <MenuSeparator />
            </>
          )}
          <MenuItem onClick={() => change({ type: "send-now", id: held.id })}>
            {failed ? gt`Try again` : gt`Send now`}
          </MenuItem>
          <MenuItem onClick={() => void changeTime()}>{gt`Change time`}</MenuItem>
          <MenuItem onClick={() => setEditing(true)}>{gt`Edit message`}</MenuItem>
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={() => change({ type: "cancel", id: held.id })}>
            {gt`Cancel message`}
          </MenuItem>
        </MenuPopup>
      </Menu>
      {editing ? <EditHeldMessage held={held} onClose={() => setEditing(false)} /> : null}
    </>
  );
}

function EditHeldMessage(props: {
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Edit message</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            autoFocus
            aria-label={gt`Message`}
            rows={8}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={saving || (text.trim().length === 0 && held.attachmentNames.length === 0)}
            onClick={() => void save()}
          >
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
