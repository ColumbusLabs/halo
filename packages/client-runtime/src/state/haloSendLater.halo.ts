// oxlint-disable effecttsgo/global-date -- Menus and rows on both clients work out local times outside an Effect runtime.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HALO_SEND_LATER_METHOD,
  HALO_SEND_LATER_SUBSCRIBE_METHOD,
  type HaloHeldMessage,
  type HaloSendLaterAction,
} from "@t3tools/contracts/haloSendLater.halo";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, mSource, msg } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { deriveThreadTitleSeed } from "../operations/threadTitle.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface EnvironmentHeldMessage extends HaloHeldMessage {
  readonly environmentId: EnvironmentId;
}

const NONE_HELD: ReadonlyArray<EnvironmentHeldMessage> = [];

export function createHaloSendLaterAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  input: {
    readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
    readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  },
) {
  const subscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "halo-send-later:held",
    tag: HALO_SEND_LATER_SUBSCRIBE_METHOD,
  });
  const offeredAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.configValueAtom(environmentId))?.haloSendLater === true),
  );
  const heldAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<EnvironmentHeldMessage> => {
      // Older servers lack the method, so only one that says it is there is asked.
      if (!get(offeredAtom(environmentId))) return NONE_HELD;
      const held = AsyncResult.getOrElse(
        get(subscription({ environmentId, input: {} })),
        () => null,
      );
      return held === null || held.length === 0
        ? NONE_HELD
        : held.map((item) => ({ ...item, environmentId }));
    }).pipe(Atom.withLabel(`halo-send-later:held:${environmentId}`)),
  );
  return {
    /** What one environment holds to send later. */
    heldAtom,
    /** New chats waiting for their time, soonest first, across every environment. */
    heldNewChatsAtom: Atom.make((get): ReadonlyArray<EnvironmentHeldMessage> => {
      const held = [...get(input.serverConfigsAtom).keys()].flatMap((environmentId) =>
        get(heldAtom(environmentId)).filter((item) => item.startsThread),
      );
      return held.length === 0
        ? NONE_HELD
        : // `held` is this read's own array, and Hermes lacks toSorted.
          held.sort((left, right) => Date.parse(left.runAt) - Date.parse(right.runAt));
    }).pipe(Atom.withLabel("halo-send-later:held-new-chats")),
    act: createEnvironmentRpcCommand(runtime, {
      label: "halo-send-later:act",
      tag: HALO_SEND_LATER_METHOD,
    }),
  };
}

type FormatTime = (date: Date) => string;

function localDay(date: Date, daysAhead: number, hour = 0): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + daysAhead, hour);
}

export interface SendLaterChoice {
  readonly id: "one-hour" | "three-hours" | "tomorrow";
  readonly label: string;
  /** The time it would go out. */
  readonly when: string;
}

/** When a choice sends, counted from the moment it is picked rather than when the menu opened. */
export function sendLaterTime(id: SendLaterChoice["id"], now: Date): string {
  const hours = { "one-hour": 1, "three-hours": 3 };
  return (
    id === "tomorrow" ? localDay(now, 1, 9) : new Date(now.getTime() + hours[id] * 3_600_000)
  ).toISOString();
}

export function sendLaterChoices(
  now: Date,
  formatTime: FormatTime,
  resolve: M = mSource,
): ReadonlyArray<SendLaterChoice> {
  const time = (id: SendLaterChoice["id"]) => formatTime(new Date(sendLaterTime(id, now)));
  return [
    { id: "one-hour", label: resolve(msg("In 1 hour")), when: time("one-hour") },
    { id: "three-hours", label: resolve(msg("In 3 hours")), when: time("three-hours") },
    { id: "tomorrow", label: resolve(msg("Tomorrow")), when: time("tomorrow") },
  ];
}

/** "Sends at 4:30 PM", with the day when it is not today. */
export function sendLaterLabel(
  runAt: string,
  now: Date,
  formatTime: FormatTime,
  resolve: M = mSource,
  locale?: string,
): string {
  const at = new Date(runAt);
  const time = formatTime(at);
  if (at < localDay(now, 1)) return resolve(msg`Sends at ${{ time }}`);
  if (at < localDay(now, 2)) return resolve(msg`Sends tomorrow at ${{ time }}`);
  const day = at.toLocaleDateString(
    locale,
    at < localDay(now, 7)
      ? { weekday: "short" }
      : {
          month: "short",
          day: "numeric",
          ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
        },
  );
  return resolve(msg`Sends ${{ day }} at ${{ time }}`);
}

/** The line under a held message: its time, or that it is going out or was not sent. */
export function heldMessageStatus(
  held: Pick<HaloHeldMessage, "runAt" | "status">,
  now: Date,
  formatTime: FormatTime,
  resolve: M = mSource,
  locale?: string,
): string {
  if (held.status === "sending") return resolve(msg("Sending…"));
  if (held.status === "failed") return resolve(msg("Not sent"));
  return sendLaterLabel(held.runAt, now, formatTime, resolve, locale);
}

/** One line naming a held message: a new chat's title, a reply's text, or its files. */
export function heldMessageTitle(held: HaloHeldMessage): string {
  const text = editableHeldText(held.text).replace(/\s+/gu, " ").trim();
  return (held.startsThread && held.title) || text || held.attachmentNames.join(", ");
}

export function heldReplies<T extends HaloHeldMessage>(held: ReadonlyArray<T>, threadId: ThreadId) {
  return held.filter((item) => !item.startsThread && item.threadId === threadId);
}

/** References to files and threads show as `[name]` while a held message is edited as text. */
export function editableHeldText(text: string): string {
  return replaceComposerContextReferences(text, ({ label }) => `[${label}]`);
}

/** Puts the references back where their `[name]` still stands. */
function restoreHeldText(original: string, edited: string): string {
  let result = "";
  let rest = edited;
  for (const { label, source } of collectComposerContextReferences(original)) {
    const marker = `[${label}]`;
    const index = rest.indexOf(marker);
    if (index === -1) continue;
    result += rest.slice(0, index) + source;
    rest = rest.slice(index + marker.length);
  }
  return result + rest;
}

/** Null when nothing changed. */
export function editHeldText(
  held: HaloHeldMessage,
  edited: string,
  resolve: M = mSource,
): Extract<HaloSendLaterAction, { type: "edit" }> | null {
  if (edited === editableHeldText(held.text)) return null;
  const text = restoreHeldText(held.text, edited);
  return {
    type: "edit",
    id: held.id,
    text,
    ...(held.startsThread && text.trim().length > 0
      ? { title: deriveThreadTitleSeed({ text, attachments: [] }, resolve) }
      : {}),
  };
}
