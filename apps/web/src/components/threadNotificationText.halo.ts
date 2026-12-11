// Halo titles a thread notification with the chat and quotes what happened, as its phone does.
// Upstream says what happened in the title and names the chat underneath.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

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
    readonly source: Pick<EnvironmentThreadShell["source"], "latestVisibleMessage" | "lastError">;
  };
  readonly projectTitle: string | undefined;
}): { readonly title: string; readonly body: string } {
  const { kind, status, statusTitle, thread } = input;
  const reply = thread.source.latestVisibleMessage;
  const detail =
    status === "failed"
      ? thread.source.lastError
      : kind === "completion" && reply?.role === "assistant"
        ? reply.text
        : null;
  const chatTitle = thread.title.trim() === PLACEHOLDER_TITLE ? "" : thread.title;
  return {
    title:
      plainLine(chatTitle, TITLE_LIMIT) ??
      plainLine(input.projectTitle, TITLE_LIMIT) ??
      statusTitle,
    body: plainLine(detail, BODY_LIMIT) ?? statusTitle,
  };
}
