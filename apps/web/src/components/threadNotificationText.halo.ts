// Halo titles a thread notification with the chat and quotes what happened, as its phone does.
// Upstream says what happened in the title and names the chat underneath.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import type { ThreadNotificationKind } from "./ThreadNotificationCoordinator.logic";

const TITLE_LIMIT = 80;
const BODY_LIMIT = 160;
const PLACEHOLDER_TITLE = "New thread";

/** Markdown to one plain line, cut at a word near `limit` characters. */
function plainLine(text: string | null | undefined, limit: number): string | null {
  const plain = text
    ?.replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]+/gm, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  const chars = Array.from(plain);
  if (chars.length <= limit) return plain;
  const cut = chars.slice(0, limit - 1).join("");
  const word = cut.lastIndexOf(" ");
  return `${(word > cut.length * 0.6 ? cut.slice(0, word) : cut).trimEnd()}…`;
}

export function haloThreadNotificationText(input: {
  readonly kind: ThreadNotificationKind;
  readonly status: ThreadListStatus;
  /** Upstream's title, such as "Thread completed". */
  readonly statusTitle: string;
  readonly thread: Pick<EnvironmentThreadShell, "title"> & {
    readonly source: Pick<EnvironmentThreadShell["source"], "lastError">;
  };
  readonly projectTitle: string | undefined;
  /** The finished thread's latest reply, read from the server since shell rows leave it out. */
  readonly reply?: string | null | undefined;
  readonly m: MessageResolver;
}): { readonly title: string; readonly body: string } {
  const { kind, status, statusTitle, thread, m } = input;
  const detail =
    status === "failed" ? thread.source.lastError : kind === "completion" ? input.reply : null;
  // A chat can be saved with the placeholder in English or in the language it was made in.
  const trimmed = thread.title.trim();
  const chatTitle =
    trimmed === PLACEHOLDER_TITLE || trimmed === m(msg("New thread")) ? "" : thread.title;
  const title =
    plainLine(chatTitle, TITLE_LIMIT) ?? plainLine(input.projectTitle, TITLE_LIMIT) ?? statusTitle;
  // With nothing else to say, the status is already the title.
  const body = plainLine(detail, BODY_LIMIT) ?? (title === statusTitle ? "" : statusTitle);
  return { title, body };
}
