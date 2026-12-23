import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { HALO_LATEST_REPLY_METHOD } from "@t3tools/contracts/haloLatestReply.halo";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "../connection/runtime";

const haloLatestReplyRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:halo-latest-reply",
  tag: HALO_LATEST_REPLY_METHOD,
});

// A completion notice waits this long for the reply it quotes, then goes out with its status.
const REPLY_WAIT_MS = 1_500;

/** Calls `present` once with the thread's latest reply, or null when it is slow or unavailable. */
export function haloWithLatestReply(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  present: (reply: string | null) => void,
): void {
  let done = false;
  const finish = (reply: string | null) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    present(reply);
  };
  const timer = setTimeout(() => finish(null), REPLY_WAIT_MS);
  void runAtomCommand(
    registry,
    haloLatestReplyRead,
    { environmentId, input: { threadId } },
    { reportFailure: false },
  ).then(
    (result) => finish(result._tag === "Success" ? result.value.text : null),
    () => finish(null),
  );
}
