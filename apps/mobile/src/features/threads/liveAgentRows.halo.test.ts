import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { makeThreadShellFixture } from "../../test-fixtures";
import {
  chatsNeedingAgentDetail,
  liveAgentRowsByParent,
  NO_LIVE_AGENTS,
  sameLiveAgentRows,
  withLiveAgentRows,
} from "./liveAgentRows.halo";

const environmentId = EnvironmentId.make("environment-1");
const parentId = ThreadId.make("parent");
const parentKey = scopedThreadKey(environmentId, parentId);

const RUNNING: EnvironmentThreadShell["runtime"] = {
  status: "running",
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("claude"),
  providerName: null,
  lastError: null,
  lastErrorClass: null,
  lastErrorCode: null,
  usageLimitResetAt: null,
  updatedAt: "2026-12-10T00:00:00.000Z",
};

function chat(id: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  return makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-5-5" },
    ...overrides,
  });
}

function agent(
  id: string,
  parent: string,
  createdAt: string,
  overrides: Partial<EnvironmentThreadShell> = {},
) {
  return chat(id, {
    createdAt,
    runtime: RUNNING,
    lineage: {
      rootThreadId: parentId,
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
    },
    ...overrides,
  });
}

describe("liveAgentRowsByParent", () => {
  it("lists only running subagents under their chat", () => {
    const rows = liveAgentRowsByParent([
      chat("parent"),
      agent("review", "parent", "2026-12-10T00:00:01.000Z"),
      agent("finished", "parent", "2026-12-10T00:00:02.000Z", { runtime: null }),
      agent("side-chat", "parent", "2026-12-10T00:00:03.000Z", {
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          sideChat: true,
        },
      }),
      agent("step", "parent", "2026-12-10T00:00:04.000Z", {
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          workflowStep: true,
        },
      }),
      agent("archived", "parent", "2026-12-10T00:00:05.000Z", {
        archivedAt: "2026-12-10T00:01:00.000Z",
      }),
    ]);

    expect([...rows.keys()]).toEqual([parentKey]);
    expect(rows.get(parentKey)?.map((row) => row.title)).toEqual(["review"]);
    expect(rows.get(parentKey)?.[0]?.status).toBe("working");
  });

  it("lists nested agents under the listed chat, oldest first", () => {
    const rows = liveAgentRowsByParent([
      chat("parent"),
      agent("nested", "child", "2026-12-10T00:00:03.000Z"),
      agent("child", "parent", "2026-12-10T00:00:01.000Z"),
    ]);

    expect(rows.get(parentKey)?.map((row) => row.title)).toEqual(["child", "nested"]);
  });

  it("returns the shared empty map when nothing runs", () => {
    expect(
      liveAgentRowsByParent([chat("parent"), agent("done", "parent", "x", { runtime: null })]),
    ).toBe(NO_LIVE_AGENTS);
  });

  it("reads a rebuilt map with the same agents as unchanged", () => {
    const threads = [chat("parent"), agent("review", "parent", "2026-12-10T00:00:01.000Z")];
    const first = liveAgentRowsByParent(threads);
    expect(sameLiveAgentRows(first, liveAgentRowsByParent([...threads]))).toBe(true);
    expect(
      sameLiveAgentRows(
        first,
        liveAgentRowsByParent([chat("parent"), { ...threads[1]!, title: "Renamed" }]),
      ),
    ).toBe(false);
  });
});

function record(
  child: string,
  status: OrchestrationV2Subagent["status"],
  title: string | null = null,
): OrchestrationV2Subagent {
  const at = DateTime.makeUnsafe("2026-12-10T00:00:01.000Z");
  return {
    id: NodeId.make(`task-${child}`),
    threadId: parentId,
    runId: null,
    parentNodeId: NodeId.make("root"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: ProviderInstanceId.make("claude"),
    providerThreadId: null,
    childThreadId: ThreadId.make(child),
    nativeTaskRef: null,
    prompt: "Review the change",
    title,
    model: "claude-opus-5-5",
    status,
    result: null,
    startedAt: at,
    completedAt: null,
    updatedAt: at,
  };
}

describe("provider subagents", () => {
  // A provider's own subagent runs no turn of its own, so its shell reads idle while it works.
  const nativeChild = agent("native", "parent", "2026-12-10T00:00:01.000Z", { runtime: null });

  it("lists an agent its paused chat names as pending work", () => {
    const parent = chat("parent", {
      runningSubagentCount: 1,
      pendingBackgroundTasks: [
        { kind: "subagent", taskId: "task-native", childThreadId: ThreadId.make("native") },
      ],
    });

    const rows = liveAgentRowsByParent([parent, nativeChild]);

    expect(chatsNeedingAgentDetail([parent, nativeChild])).toEqual([]);
    expect(rows.get(parentKey)?.map((row) => [row.title, row.status])).toEqual([
      ["native", "working"],
    ]);
  });

  it("reads a running chat's detail for agents its shell cannot name", () => {
    const parent = chat("parent", { runtime: RUNNING, runningSubagentCount: 1 });
    const threads = [parent, nativeChild];

    expect(chatsNeedingAgentDetail(threads)).toEqual([{ environmentId, threadId: parentId }]);
    expect(
      liveAgentRowsByParent(threads, new Map([[parentKey, [record("native", "running")]]]))
        .get(parentKey)
        ?.map((row) => row.title),
    ).toEqual(["native"]);
    expect(
      liveAgentRowsByParent(threads, new Map([[parentKey, [record("native", "completed")]]])),
    ).toBe(NO_LIVE_AGENTS);
  });

  it("names an agent whose shell has not arrived from its record", () => {
    const parent = chat("parent", { runtime: RUNNING, runningSubagentCount: 1 });

    const rows = liveAgentRowsByParent(
      [parent],
      new Map([[parentKey, [record("unseen", "running", "Audit the sync")]]]),
    );

    expect(rows.get(parentKey)?.map((row) => row.title)).toEqual(["Audit the sync"]);
  });
});

describe("withLiveAgentRows", () => {
  const items = [
    { type: "row", key: "parent" },
    { type: "row", key: "other" },
  ] as const;
  const parentOf = (item: (typeof items)[number]) =>
    item.key === "parent" ? { key: parentKey, title: "Parent", indented: true } : null;

  it("puts a chat's agents right after its row and marks the last one", () => {
    const rows = liveAgentRowsByParent([
      chat("parent"),
      agent("first", "parent", "2026-12-10T00:00:01.000Z"),
      agent("second", "parent", "2026-12-10T00:00:02.000Z"),
    ]);

    const result = withLiveAgentRows(items, rows, parentOf);

    expect(
      result.map((item) =>
        item.type === "drawer-agent"
          ? `${item.row.title}:${item.last}:${item.indented}:${item.parentTitle}`
          : item.key,
      ),
    ).toEqual(["parent", "first:false:true:Parent", "second:true:true:Parent", "other"]);
  });

  it("places a chat's agents once when the chat is listed twice", () => {
    const rows = liveAgentRowsByParent([
      chat("parent"),
      agent("first", "parent", "2026-12-10T00:00:01.000Z"),
    ]);
    const twice = [...items, { type: "row", key: "parent" }] as const;

    const keys = withLiveAgentRows(twice, rows, parentOf).map((item) => item.key);

    expect(keys.filter((key) => key.startsWith("drawer-agent:"))).toHaveLength(1);
  });

  it("leaves the list untouched when no agent runs", () => {
    expect(withLiveAgentRows(items, NO_LIVE_AGENTS, parentOf)).toBe(items);
  });
});
