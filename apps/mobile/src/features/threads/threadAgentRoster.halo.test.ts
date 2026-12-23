import type {
  OrchestrationV2Run,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { mergeThreadAgentRoster, mergeThreadAgentSource } from "./threadAgentRoster.halo";

const at = (iso: string) => DateTime.makeUnsafe(iso);

function agent(
  id: string,
  overrides: {
    readonly runId?: string | null;
    readonly status?: OrchestrationV2Subagent["status"];
    readonly startedAt?: string | null;
    readonly updatedAt?: string;
  } = {},
): OrchestrationV2Subagent {
  const startedAt =
    overrides.startedAt === undefined ? "2026-01-01T00:00:00Z" : overrides.startedAt;
  return {
    id,
    threadId: "thread-1",
    runId: overrides.runId === undefined ? "run-1" : overrides.runId,
    status: overrides.status ?? "completed",
    startedAt: startedAt === null ? null : at(startedAt),
    updatedAt: at(overrides.updatedAt ?? "2026-01-01T00:00:00Z"),
  } as unknown as OrchestrationV2Subagent;
}

const run = (id: string, status: OrchestrationV2Run["status"]) =>
  ({ id, status }) as unknown as Pick<OrchestrationV2Run, "id" | "status">;

const ids = (subagents: ReadonlyArray<OrchestrationV2Subagent>) =>
  subagents.map((subagent) => subagent.id);

describe("mergeThreadAgentRoster", () => {
  it("passes the live agents through until history loads", () => {
    const live = [agent("a", { status: "running" })];
    expect(mergeThreadAgentRoster(live, null)).toBe(live);
  });

  it("keeps a finished agent from an earlier run", () => {
    const old = agent("old", { runId: "run-1", startedAt: "2026-01-01T00:00:00Z" });
    const current = agent("new", { runId: "run-2", startedAt: "2026-01-02T00:00:00Z" });
    const roster = mergeThreadAgentRoster([current], {
      runs: [run("run-1", "completed"), run("run-2", "running")],
      subagents: [old, current],
    });
    expect(ids(roster)).toEqual(["old", "new"]);
    expect(roster[0]?.status).toBe("completed");
  });

  it("prefers the live status over the fetched one", () => {
    const fetched = agent("a", { status: "running" });
    const live = agent("a", { status: "completed" });
    const roster = mergeThreadAgentRoster([live], { runs: [], subagents: [fetched] });
    expect(roster).toEqual([live]);
  });

  it("leaves out agents of a rolled-back run but keeps run-less ones", () => {
    const roster = mergeThreadAgentRoster([], {
      runs: [run("run-1", "rolled_back"), run("run-2", "completed")],
      subagents: [
        agent("undone", { runId: "run-1" }),
        agent("kept", { runId: "run-2" }),
        agent("loose", { runId: null }),
      ],
    });
    expect(ids(roster).toSorted()).toEqual(["kept", "loose"]);
  });

  it("orders by start time, then updated time when unstarted, then id", () => {
    const roster = mergeThreadAgentRoster([], {
      runs: [],
      subagents: [
        agent("c", { startedAt: "2026-01-03T00:00:00Z" }),
        agent("b", { startedAt: "2026-01-01T00:00:00Z" }),
        agent("pending", { startedAt: null, updatedAt: "2026-01-02T00:00:00Z" }),
        agent("a", { startedAt: "2026-01-01T00:00:00Z" }),
      ],
    });
    expect(ids(roster)).toEqual(["a", "b", "pending", "c"]);
  });

  it("adds a live agent the history has not caught up with", () => {
    const roster = mergeThreadAgentRoster(
      [agent("fresh", { status: "running", startedAt: "2026-01-05T00:00:00Z" })],
      { runs: [], subagents: [agent("old")] },
    );
    expect(ids(roster)).toEqual(["old", "fresh"]);
  });
});

describe("mergeThreadAgentSource", () => {
  const source = (
    runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>,
    subagents: ReadonlyArray<OrchestrationV2Subagent>,
  ) => ({ runs, subagents }) as unknown as Parameters<typeof mergeThreadAgentSource>[0];

  it("passes the live source through until history loads", () => {
    const live = source([run("run-2", "running")], [agent("new", { runId: "run-2" })]);
    expect(mergeThreadAgentSource(live, null)).toBe(live);
  });

  it("keeps earlier runs' agents and lets live run status win", () => {
    const merged = mergeThreadAgentSource(
      source(
        [run("run-2", "completed")],
        [agent("new", { runId: "run-2", startedAt: "2026-01-02T00:00:00Z" })],
      ),
      source(
        [run("run-1", "completed"), run("run-2", "running")],
        [
          agent("old", { runId: "run-1" }),
          agent("new", { runId: "run-2", status: "running", startedAt: "2026-01-02T00:00:00Z" }),
        ],
      ),
    );
    expect(merged?.runs.map((entry) => [entry.id, entry.status])).toEqual([
      ["run-1", "completed"],
      ["run-2", "completed"],
    ]);
    expect(ids(merged?.subagents ?? [])).toEqual(["old", "new"]);
    expect(merged?.subagents[1]?.status).toBe("completed");
  });

  it("drops agents whose run the live snapshot reports rolled back", () => {
    const merged = mergeThreadAgentSource(
      source([run("run-1", "rolled_back")], []),
      source([run("run-1", "completed")], [agent("undone", { runId: "run-1" })]),
    );
    expect(merged?.subagents).toEqual([]);
  });
});
