import type { MenuAction } from "@react-native-menu/menu";
import { sendLaterChoices, sendLaterTime } from "@t3tools/client-runtime/state/haloSendLater";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";

import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";

export function useFormatTime(): (date: Date) => string {
  const locale = useFormattingLocale();
  return (date) => date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

export function SendLaterTimeSheet(props: {
  readonly initialDate?: Date;
  readonly onClose: () => void;
  readonly onPick: (sendAt: string) => void;
}) {
  const gt = useGT();
  return (
    <CustomSnoozeSheet
      onClose={props.onClose}
      onSnooze={props.onPick}
      initialDate={props.initialDate}
      copy={{
        title: gt`Send later`,
        cancel: gt`Cancel sending later`,
        confirm: gt({ context: "verb, confirm button" })`Schedule`,
      }}
    />
  );
}

/** The times offered when the send button is held, and the sheet behind "Pick a time…". */
export function useSendLaterMenu(offered: boolean, onPick: (sendAt: string) => void) {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useFormatTime();
  const now = useNowMinuteMs(offered);
  const [picking, setPicking] = useState(false);
  const choices = offered ? sendLaterChoices(new Date(now), formatTime, m) : [];
  const actions: ReadonlyArray<MenuAction> = offered
    ? [
        ...choices.map((choice) => ({
          id: `later:${choice.id}`,
          title: choice.label,
          subtitle: choice.when,
          image: "clock",
        })),
        { id: "later:pick", title: gt`Pick a time…`, image: "calendar" },
      ]
    : [];
  const sheet: ReactNode = picking ? (
    <SendLaterTimeSheet onClose={() => setPicking(false)} onPick={onPick} />
  ) : null;
  return {
    actions,
    sheet,
    /** False when the event is another action of the same menu. */
    handle: (event: string): boolean => {
      if (event === "later:pick") {
        setPicking(true);
        return true;
      }
      const choice = choices.find(({ id }) => event === `later:${id}`);
      if (!choice) return false;
      onPick(sendLaterTime(choice.id, new Date()));
      return true;
    },
  };
}
