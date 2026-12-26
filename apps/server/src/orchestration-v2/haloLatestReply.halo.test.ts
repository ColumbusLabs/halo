import { it } from "@effect/vitest";
import { HALO_LATEST_REPLY_MAX_CHARS } from "@t3tools/contracts/haloLatestReply.halo";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { expect, vi } from "vite-plus/test";

import { haloLatestReply } from "./haloLatestReply.halo.ts";
import type * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread-1");

const threads = (text: string | undefined, deletedAt: string | null = null) => {
  const getThreadRecords = vi.fn(() =>
    Effect.succeed({
      thread: { id: threadId, deletedAt },
      messages: text === undefined ? [] : [{ role: "assistant", text }],
    }),
  );
  return {
    service: {
      getThreadRecords,
    } as unknown as ThreadManagementService.ThreadManagementService["Service"],
    getThreadRecords,
  };
};

it.effect("reads one assistant row and returns its reply cut short", () =>
  Effect.gen(function* () {
    const { service, getThreadRecords } = threads(`  ${"word ".repeat(400)}`);
    const { text } = yield* haloLatestReply(service, threadId);
    expect(getThreadRecords).toHaveBeenCalledWith(threadId, ["messages"], {
      messageRoles: ["assistant"],
      recentMessageLimit: 1,
    });
    expect(Array.from(text ?? "")).toHaveLength(HALO_LATEST_REPLY_MAX_CHARS);
    expect(text?.startsWith("word word")).toBe(true);
  }),
);

it.effect("has no reply for a thread without one or a deleted thread", () =>
  Effect.gen(function* () {
    expect(yield* haloLatestReply(threads(undefined).service, threadId)).toEqual({ text: null });
    expect(yield* haloLatestReply(threads("   ").service, threadId)).toEqual({ text: null });
    expect(
      yield* haloLatestReply(threads("Done", "2026-12-11T00:00:00.000Z").service, threadId),
    ).toEqual({ text: null });
  }),
);

it.effect("slices multi-code-unit emoji replies on exact code point boundaries", () =>
  Effect.gen(function* () {
    const emojiReply = "🚀✨".repeat(HALO_LATEST_REPLY_MAX_CHARS);
    const { text } = yield* haloLatestReply(threads(emojiReply).service, threadId);
    expect(text).not.toBeNull();
    expect(Array.from(text ?? "")).toHaveLength(HALO_LATEST_REPLY_MAX_CHARS);
    expect(text).toBe(Array.from(emojiReply).slice(0, HALO_LATEST_REPLY_MAX_CHARS).join(""));
  }),
);
