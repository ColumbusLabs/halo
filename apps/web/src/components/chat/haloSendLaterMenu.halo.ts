import { sendLaterChoices, sendLaterTime } from "@t3tools/client-runtime/state/haloSendLater";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { readLocalApi } from "../../localApi";
import { formatShortTimestamp } from "../../timestampFormat";
import { requestCustomSnooze } from "../customSnoozeDialogStore";

interface SendEvent {
  readonly preventDefault: () => void;
}

/** A send's event also says when to send it, so the time reaches the send without new arguments. */
export function sendLaterEvent(haloSendAt: string): SendEvent & { readonly haloSendAt: string } {
  return { preventDefault: () => undefined, haloSendAt };
}

/** When a send asked to go out, or null for now. */
export function haloSendAt(event: SendEvent | undefined): string | null {
  return event && "haloSendAt" in event && typeof event.haloSendAt === "string"
    ? event.haloSendAt
    : null;
}

export type SendMenuChoice =
  | { readonly type: "dispatch"; readonly mode: "queue" | "steer" }
  | { readonly type: "later"; readonly sendAt: string };

/** The menu a right-click on the send button opens. */
export async function chooseHowToSend(input: {
  readonly position: { readonly x: number; readonly y: number };
  /** Running work can take the message now or after this turn. */
  readonly offersFollowUps: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly resolve: MessageResolver;
}): Promise<SendMenuChoice | null> {
  const { resolve } = input;
  const choices = sendLaterChoices(
    new Date(),
    (date) => formatShortTimestamp(date.toISOString(), input.timestampFormat),
    resolve,
  );
  const items: ContextMenuItem[] = [
    ...(input.offersFollowUps
      ? [
          { id: "queue", label: resolve(msg("Queue message")) },
          { id: "steer", label: resolve(msg("Steer message")) },
        ]
      : []),
    ...choices.map((choice, index) => ({
      id: choice.id,
      label: choice.label,
      detail: choice.when,
      separatorBefore: index === 0 && input.offersFollowUps,
    })),
    { id: "pick", label: resolve(msg("Pick a time…")) },
  ];
  // Send sits by the window's edge, where a menu without a width shrinks until its labels cut off.
  const clicked = await readLocalApi()?.contextMenu.show(items, input.position, undefined, {
    minWidth: 224,
  });
  if (clicked === "queue" || clicked === "steer") return { type: "dispatch", mode: clicked };
  if (clicked === "pick") {
    const picked = await requestCustomSnooze({ for: "send-later" });
    return picked && { type: "later", sendAt: picked.snoozedUntil };
  }
  const choice = choices.find(({ id }) => id === clicked);
  return choice ? { type: "later", sendAt: sendLaterTime(choice.id, new Date()) } : null;
}
