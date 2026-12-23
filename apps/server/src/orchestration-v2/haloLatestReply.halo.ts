import { haloLatestReplyExcerpt } from "@t3tools/contracts/haloLatestReply.halo";
import { OrchestrationV2GetThreadProjectionError } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import type * as ThreadManagementService from "./ThreadManagementService.ts";

/** Reads one assistant message row, so a finished thread's notification can quote its reply. */
export const haloLatestReply = Effect.fn("HaloLatestReply.read")(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  threadId: ThreadId,
) {
  const records = yield* threads
    .getThreadRecords(threadId, ["messages"], {
      messageRoles: ["assistant"],
      recentMessageLimit: 1,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadProjectionError({
            threadId,
            message: "Failed to load the latest reply",
            cause,
          }),
      ),
    );
  if (records.thread.deletedAt !== null) return { text: null };
  return { text: haloLatestReplyExcerpt(records.messages.at(-1)?.text) };
});
