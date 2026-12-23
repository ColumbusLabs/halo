import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export type ThreadAgentHistory = Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;

// The live snapshot keeps only recent subagents; this unwindowed slice holds every one the thread ran.
// Mounted only while the Agents sheet shows All, so each open reads fresh records.
export const threadAgentHistoryQueryAtom = createEnvironmentRpcQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:orchestration:thread-agent-history",
    tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
    staleTimeMs: 0,
    idleTtlMs: 0,
  },
);

export function useThreadAgentHistory(
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
  liveKey: string,
): ThreadAgentHistory | null {
  const query = useEnvironmentQuery(
    target === null
      ? null
      : threadAgentHistoryQueryAtom({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, fields: ["runs", "subagents"] },
        }),
  );
  const { refresh } = query;
  const seenLiveKey = useRef(liveKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an earlier turn's agent that settles leaves the live list, so the fetched copy must be re-read or it stays running
  useEffect(() => {
    if (seenLiveKey.current === liveKey) return;
    seenLiveKey.current = liveKey;
    if (target !== null) refresh();
  }, [liveKey, refresh, target]);
  return query.data === null ? null : { runs: query.data.runs, subagents: query.data.subagents };
}
