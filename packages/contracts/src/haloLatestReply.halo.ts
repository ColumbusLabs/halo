import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId } from "./baseSchemas.ts";
import { OrchestrationV2GetThreadProjectionError } from "./orchestrationV2.ts";

/**
 * A thread's latest assistant reply, cut short, for Halo's completion notifications. Shell rows
 * leave message bodies out, so a client asks for this one excerpt when a thread finishes.
 * Servers without it fail only this request; clients then show the status alone.
 */
export const HALO_LATEST_REPLY_METHOD = "orchestration.haloLatestReply";
export const HALO_LATEST_REPLY_MAX_CHARS = 500;

export const HaloLatestReplyRpc = Rpc.make(HALO_LATEST_REPLY_METHOD, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({ text: Schema.NullOr(Schema.String) }),
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

/** The first characters of a reply, whole code points only; null when it has no text. */
export function haloLatestReplyExcerpt(text: string | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  return chars.length <= HALO_LATEST_REPLY_MAX_CHARS
    ? trimmed
    : chars.slice(0, HALO_LATEST_REPLY_MAX_CHARS).join("");
}
