import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveTimelineEntriesFromVisibleTurnItems } from "./session-logic";

const now = DateTime.makeUnsafe("2026-09-05T00:00:00.000Z");

const baseItem = {
  threadId: ThreadId.make("thread-1"),
  runId: RunId.make("run-1"),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};

function makeSystemNotice(
  id: string,
  ordinal: number,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "system_notice" }>>,
): OrchestrationV2ProjectedTurnItem {
  const item: OrchestrationV2TurnItem = {
    ...baseItem,
    id: TurnItemId.make(id),
    ordinal,
    type: "system_notice",
    message: "System notice",
    ...overrides,
  };
  return {
    position: ordinal,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
}

describe("Halo hidden system notices", () => {
  it("hides MCP sign-in and Codex MCP startup-failure notices while keeping other system notices", () => {
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        makeSystemNotice("notice-mcp-signin", 0, {
          message: "The plugin:design:linear MCP server needs a sign-in before Claude can use it.",
          level: "warning",
          mcpSignIn: { server: "plugin:design:linear" },
        }),
        makeSystemNotice("notice-codex-startup", 1, {
          message: "MCP server foo failed to start",
          level: "warning",
          nativeItemRef: {
            driver: ProviderDriverKind.make("codex"),
            nativeId: "mcp-startup-failed:foo",
            strength: "strong",
          },
        }),
        makeSystemNotice("notice-regular", 2, {
          message: "Workspace environment updated",
          level: "info",
        }),
      ],
      optimisticMessages: [],
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: TurnItemId.make("notice-regular"),
      kind: "work",
      entry: {
        label: "Workspace environment updated",
      },
    });
  });
});
