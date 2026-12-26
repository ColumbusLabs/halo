import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  chatsNeedingAgentDetail,
  haloAgentRowsByParent,
  resolveHaloAgentRows,
} from "./haloSidebarAgents.halo";
import {
  haloChronologicalRows,
  haloDateBucket,
  haloProjectRows,
  haloThreadKey,
  type HaloSidebarHistory,
  type HaloSidebarProject,
  type HaloSidebarRow,
} from "./haloSidebarOrganization.halo";

const environmentId = EnvironmentId.make("env");

const project = (
  key: string,
  refs: ReadonlyArray<string>,
  options: { readonly pinned?: boolean; readonly standalone?: boolean } = {},
): HaloSidebarProject => ({
  key,
  pinned: options.pinned ?? false,
  standalone: options.standalone ?? false,
  projectRefs: refs.map((ref) => ({ environmentId, projectId: ProjectId.make(ref) })),
});

const thread = (
  id: string,
  projectId = "a",
  updatedAt = "2026-12-05T12:00:00.000Z",
  overrides: ThreadFixtureOverrides = {},
): EnvironmentThreadShell =>
  makeThreadFixture({
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make(projectId),
    title: id,
    updatedAt,
    ...overrides,
  });

const completedRun = (id: string, at: string) => ({
  runId: RunId.make(id),
  status: "completed" as const,
  requestedAt: at,
  startedAt: at,
  completedAt: at,
  assistantMessageId: null,
});

/** One short line per row, in the order the sidebar draws them. */
const outline = (rows: ReadonlyArray<HaloSidebarRow>) =>
  rows.map((row) => {
    switch (row.type) {
      case "thread":
        return row.projectKey === null ? row.thread.id : `${row.projectKey}/${row.thread.id}`;
      case "show-more":
        return `${row.key} ${row.showingAll ? "all" : row.hiddenCount}`;
      default:
        return row.key;
    }
  });

const threadIds = (rows: ReadonlyArray<HaloSidebarRow>) =>
  rows.flatMap((row) => (row.type === "thread" ? [row.thread.id as string] : []));

const projectRows = (
  projects: ReadonlyArray<HaloSidebarProject>,
  chats: ReadonlyArray<EnvironmentThreadShell>,
  expanded: ReadonlyArray<string> = [],
  extra: Partial<Parameters<typeof haloProjectRows>[0]> = {},
) =>
  haloProjectRows({
    projects,
    pinned: [],
    chats,
    expandedProjects: new Set(expanded),
    ...extra,
  });

const datedRows = (
  chats: ReadonlyArray<EnvironmentThreadShell>,
  now: Date,
  extra: Partial<Parameters<typeof haloChronologicalRows>[0]> = {},
) =>
  haloChronologicalRows({
    pinned: [],
    chats,
    now,
    prioritize: false,
    collapsedSections: new Set(),
    ...extra,
  });

const chatsOn = (count: number, updatedAt?: string, prefix = "chat", projectId = "a") =>
  Array.from({ length: count }, (_, index) => thread(`${prefix}-${index}`, projectId, updatedAt));

describe("the project view", () => {
  it("lists collapsed folders without their chats", () => {
    const rows = projectRows([project("p", ["a"])], [thread("chat")]);
    expect(outline(rows)).toEqual(["section:projects", "project:p"]);
    expect(rows[1]).toMatchObject({ expanded: false, chats: [{ id: "chat" }] });
  });

  it("groups every checkout of a project and sorts its chats newest first", () => {
    const rows = projectRows(
      [project("group", ["a", "b"]), project("other", ["c"])],
      [
        thread("older", "a", "2026-12-05T10:00:00.000Z"),
        thread("newest", "b", "2026-12-05T12:50:00.000Z"),
        thread("middle", "a", "2026-12-05T11:00:00.000Z"),
        thread("elsewhere", "c"),
      ],
      ["group"],
    );
    expect(outline(rows)).toEqual([
      "section:projects",
      "project:group",
      "group/newest",
      "group/middle",
      "group/older",
      "project:other",
    ]);
  });

  it("keeps pinned chats in pin order below pinned projects, outside their folders", () => {
    const rows = projectRows(
      [project("halo", ["a"]), project("other", ["b"], { pinned: true })],
      [thread("chat")],
      ["halo"],
      { pinned: [thread("pinned-first"), thread("pinned-second", "b")] },
    );
    expect(outline(rows)).toEqual([
      "section:pinned",
      "project:other",
      "pinned-first",
      "pinned-second",
      "section:projects",
      "project:halo",
      "halo/chat",
    ]);
  });

  it("says so when an open folder has no chats", () => {
    expect(outline(projectRows([project("p", ["a"])], [], ["p"]))).toEqual([
      "section:projects",
      "project:p",
      "project-empty:p",
    ]);
  });

  it("shows five chats per folder, with a row to show the rest and back", () => {
    const chats = chatsOn(8);
    const capped = projectRows([project("p", ["a"])], chats, ["p"]);
    expect(threadIds(capped)).toEqual(["chat-0", "chat-1", "chat-2", "chat-3", "chat-4"]);
    expect(outline(capped).at(-1)).toBe("show-more:p 3");

    const all = projectRows([project("p", ["a"])], chats, ["p"], { showAll: new Set(["p"]) });
    expect(threadIds(all)).toHaveLength(8);
    expect(outline(all).at(-1)).toBe("show-more:p all");
    expect(outline(projectRows([project("p", ["a"])], chatsOn(5), ["p"])).at(-1)).toBe("p/chat-4");
  });

  it("keeps the open chat listed past the limit and inside a closed folder", () => {
    const chats = chatsOn(7);
    const keepVisible = (chat: EnvironmentThreadShell) => chat.id === "chat-6";
    expect(threadIds(projectRows([project("p", ["a"])], chats, ["p"], { keepVisible }))).toEqual([
      "chat-0",
      "chat-1",
      "chat-2",
      "chat-3",
      "chat-4",
      "chat-6",
    ]);
    expect(outline(projectRows([project("p", ["a"])], chats, [], { keepVisible }))).toEqual([
      "section:projects",
      "project:p",
      "p/chat-6",
    ]);
  });

  it("lists nothing without projects", () => {
    expect(projectRows([], [thread("chat")])).toEqual([]);
  });

  it("lists chats without a project under their own heading, and finished chats in History", () => {
    const done = thread("done");
    const history: HaloSidebarHistory = {
      counts: new Map([["p", 2]]),
      expandedKey: "p",
      rows: [done],
      state: undefined,
      openChat: null,
    };
    const projects = [project("p", ["a"]), project("scratch", ["s"], { standalone: true })];
    const rows = projectRows(projects, [thread("project-chat"), thread("loose", "s")], ["p"], {
      history,
    });
    expect(outline(rows)).toEqual([
      "section:projects",
      "project:p",
      "p/project-chat",
      "history:p",
      "p/done",
      "history-more:p",
      "section:standalone",
      "loose",
    ]);
    const closed = projectRows(projects, [], ["p"], {
      history: { ...history, expandedKey: null, rows: [] },
    });
    expect(closed.at(-1)).toMatchObject({ type: "history", count: 2, expanded: false });
    const open = projectRows(projects, [], ["p"], {
      history: {
        ...history,
        expandedKey: null,
        rows: [],
        openChat: { key: "p", thread: done },
      },
    });
    expect(outline(open).slice(-2)).toEqual(["history:p", "p/done"]);
  });

  it("limits pinned and standalone chats", () => {
    const projects = [project("p", ["a"]), project("scratch", ["s"], { standalone: true })];
    const rows = projectRows(projects, chatsOn(7, undefined, "loose", "s"), [], {
      pinned: chatsOn(7, undefined, "pin"),
    });
    expect(outline(rows).filter((line) => line.startsWith("show-more"))).toEqual([
      "show-more:section:pinned 2",
      "show-more:section:standalone 2",
    ]);
  });
});

describe("the priority and chronological views", () => {
  const now = new Date(2026, 11, 5, 18);
  const today = new Date(2026, 11, 5, 10).toISOString();
  const yesterday = new Date(2026, 11, 4, 16).toISOString();

  it("moves a read result from Priority to its date", () => {
    const result = thread("result", "a", yesterday, {
      lastVisitedAt: new Date(2026, 11, 4, 14).toISOString(),
      latestRun: completedRun("result-run", yesterday),
      runtime: null,
    });
    const question = thread("question", "a", yesterday, { hasPendingUserInput: true });
    const working = thread("working", "a", yesterday, { remoteWorking: true });
    const idle = thread("idle", "b", today);
    const rows = (entry: EnvironmentThreadShell, collapsed: ReadonlyArray<string> = []) =>
      outline(
        datedRows([idle, working, entry, question], now, {
          prioritize: true,
          collapsedSections: new Set(collapsed),
        }),
      );
    expect(rows(result)).toEqual([
      "section:priority",
      "question",
      "result",
      "working",
      "date:today",
      "idle",
    ]);
    const read = { ...result, lastVisitedAt: today };
    expect(rows(read)).toEqual([
      "section:priority",
      "question",
      "working",
      "date:today",
      "idle",
      "date:yesterday",
      "result",
    ]);
    expect(rows(read, ["section:priority", "date:yesterday"])).toEqual([
      "section:priority",
      "date:today",
      "idle",
      "date:yesterday",
    ]);
  });

  it("only prioritizes a proposed plan while the chat is still in plan mode", () => {
    const seen = { lastVisitedAt: today, hasActionableProposedPlan: true };
    const rows = datedRows(
      [
        thread("default-old-plan", "a", yesterday, { ...seen, interactionMode: "default" }),
        thread("plan-ready", "a", yesterday, { ...seen, interactionMode: "plan" }),
      ],
      now,
      { prioritize: true },
    );
    expect(outline(rows)).toEqual([
      "section:priority",
      "plan-ready",
      "date:yesterday",
      "default-old-plan",
    ]);
  });

  it("lists chats newest first under date headings", () => {
    expect(
      outline(
        datedRows(
          [thread("old", "a", new Date(2026, 11, 1, 12).toISOString()), thread("new", "b", today)],
          now,
        ),
      ),
    ).toEqual(["date:today", "new", "date:week", "old"]);
  });

  it("keeps pinned chats above Priority and dates in a foldable section", () => {
    const pinned = [thread("pinned", "a", today)];
    const chats = [thread("new", "b", today)];
    for (const prioritize of [false, true]) {
      expect(
        outline(datedRows(chats, now, { pinned, prioritize, pinnedProjectKeys: ["halo"] })),
      ).toEqual(["section:pinned", "project:halo", "pinned", "date:today", "new"]);
    }
    expect(
      outline(datedRows(chats, now, { pinned, collapsedSections: new Set(["section:pinned"]) })),
    ).toEqual(["section:pinned", "date:today", "new"]);
  });

  it("shows five chats per date heading, each on its own", () => {
    const chats = [
      ...chatsOn(7, today, "today"),
      ...chatsOn(7, new Date(2026, 11, 4, 10).toISOString(), "yesterday"),
    ];
    const rows = datedRows(chats, now, { showAll: new Set(["date:yesterday"]) });
    expect(outline(rows).filter((line) => line.startsWith("show-more"))).toEqual([
      "show-more:date:today 2",
      "show-more:date:yesterday all",
    ]);
    expect(threadIds(rows)).toHaveLength(12);
  });

  it("keeps the open chat listed past a limit and under a closed heading", () => {
    const keepVisible = (chat: EnvironmentThreadShell) => chat.id === "chat-7";
    const chats = chatsOn(8, today);
    expect(threadIds(datedRows(chats, now, { keepVisible })).at(-1)).toBe("chat-7");
    expect(
      outline(datedRows(chats, now, { keepVisible, collapsedSections: new Set(["date:today"]) })),
    ).toEqual(["date:today", "chat-7"]);
  });

  it("ends with one History for every finished chat", () => {
    const rows = datedRows([thread("open", "a", today)], now, {
      history: {
        counts: new Map([["all", 3]]),
        expandedKey: "all",
        rows: [thread("done")],
        state: "loading",
        openChat: null,
      },
    });
    expect(outline(rows)).toEqual([
      "date:today",
      "open",
      "history:all",
      "done",
      "history-more:all",
    ]);
  });

  it("offers no more History when the open chat is the only one left past the page", () => {
    const open = thread("done-2");
    const rows = datedRows([], now, {
      history: {
        counts: new Map([["all", 2]]),
        expandedKey: "all",
        rows: [thread("done-1")],
        state: undefined,
        openChat: { key: "all", thread: open },
      },
    });
    expect(outline(rows)).toEqual(["history:all", "done-1", "done-2"]);
  });

  it("points each chat at the heading that folds it, for keyboard navigation", () => {
    const rows = datedRows([thread("new", "a", today)], now, {
      pinned: [thread("pinned", "a", today)],
      history: {
        counts: new Map([["all", 1]]),
        expandedKey: "all",
        rows: [thread("done")],
        state: undefined,
        openChat: null,
      },
    });
    const parents = rows.flatMap((row) =>
      row.type === "thread" ? [[row.thread.id, row.parentRow] as const] : [],
    );
    expect(parents).toEqual([
      ["pinned", "section:pinned"],
      ["new", "date:today"],
      ["done", "shelf:settled"],
    ]);
  });

  it("buckets dates from the start of today", () => {
    const at = (days: number) => new Date(2026, 11, 5 - days, 12).getTime();
    expect([0, 1, 5, 20].map((days) => haloDateBucket(at(days), now).kind)).toEqual([
      "today",
      "yesterday",
      "week",
      "month",
    ]);
    expect(haloDateBucket(new Date(2026, 8, 3).getTime(), now)).toEqual({
      kind: "calendar",
      year: 2026,
      month: 8,
    });
    expect(haloDateBucket(Number.NaN, now)).toEqual({ kind: "older" });
    expect(haloDateBucket(1e16, now)).toEqual({ kind: "older" });
  });

  it("uses local calendar days across daylight saving changes", () => {
    const previous = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // 2026-03-08 is a 23-hour day there, and 2026-11-01 a 25-hour one.
      const spring = new Date(2026, 2, 9, 9);
      expect(haloDateBucket(new Date(2026, 2, 7, 23, 30).getTime(), spring).kind).toBe("week");
      expect(haloDateBucket(new Date(2026, 2, 8, 0, 30).getTime(), spring).kind).toBe("yesterday");
      const fall = new Date(2026, 10, 2, 9);
      expect(haloDateBucket(new Date(2026, 10, 1, 0, 30).getTime(), fall).kind).toBe("yesterday");
      expect(haloDateBucket(new Date(2026, 9, 31, 23, 30).getTime(), fall).kind).toBe("week");
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe("running agents", () => {
  const parent = thread("parent");
  const agent = (id: string, overrides: ThreadFixtureOverrides = {}) =>
    thread(id, "a", undefined, {
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
      ...overrides,
    });
  const idsByParent = (chats: ReadonlyArray<EnvironmentThreadShell>) =>
    [...haloAgentRowsByParent(chats, new Map())].map(([key, rows]) => [
      key,
      rows.map((row) => row.title),
    ]);

  it("lists a running agent under its chat and drops it once it finishes", () => {
    expect(idsByParent([parent, agent("busy", { remoteWorking: true })])).toEqual([
      [haloThreadKey(parent), ["busy"]],
    ]);
    expect(idsByParent([parent, agent("finished")])).toEqual([]);
  });

  it("lists a running task delegated to a linked environment from detail or remote shell", () => {
    const remoteEnv = EnvironmentId.make("linked-mac");
    const remoteThreadId = ThreadId.make("remote-task");
    const nowUtc = DateTime.makeUnsafe("2026-12-05T12:05:00.000Z");
    const remoteSubagent = {
      id: "node:remote-1",
      threadId: parent.id,
      runId: RunId.make("run-1"),
      parentNodeId: null,
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: "codex",
      providerThreadId: null,
      childThreadId: null,
      remoteChild: {
        environmentId: remoteEnv,
        threadId: remoteThreadId,
        label: "Linked Mac",
      },
      nativeTaskRef: null,
      prompt: "Inspect linked repo",
      title: "Linked build",
      model: "gpt-6",
      status: "running",
      result: null,
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
    } as unknown as OrchestrationV2Subagent;

    // Before the linked environment's shell arrives, parent detail carries `remoteChild`.
    const fromDetail = haloAgentRowsByParent(
      [parent],
      new Map([[haloThreadKey(parent), [remoteSubagent]]]),
    );
    expect(fromDetail.get(haloThreadKey(parent))).toEqual([
      {
        key: `${remoteEnv}:${remoteThreadId}`,
        ref: { environmentId: remoteEnv, threadId: remoteThreadId },
        title: "Linked build",
        status: "working",
        model: "gpt-6",
      },
    ]);

    // Once the linked environment's shell is connected, it lists under the local parent directly
    // and satisfies `chatsNeedingAgentDetail` without reopening detail.
    const parentWithCount = { ...parent, runningSubagentCount: 1 };
    const remoteShell = makeThreadFixture({
      id: remoteThreadId,
      environmentId: remoteEnv,
      projectId: ProjectId.make("remote-proj"),
      title: "Linked build",
      updatedAt: "2026-12-05T12:05:00.000Z",
      remoteWorking: true,
      delegatedFrom: {
        environmentId,
        threadId: parent.id,
        title: parent.title,
      },
    });
    expect(chatsNeedingAgentDetail([parentWithCount, remoteShell])).toEqual([]);
    expect(
      haloAgentRowsByParent([parentWithCount, remoteShell]).get(haloThreadKey(parent)),
    ).toEqual([
      {
        key: `${remoteEnv}:${remoteThreadId}`,
        ref: { environmentId: remoteEnv, threadId: remoteThreadId },
        title: "Linked build",
        status: "working",
        model: remoteShell.modelSelection.model,
      },
    ]);

    // Single-pass `resolveHaloAgentRows` matches nested subagent chains and detail fallback.
    const nestedChild = thread("nested-agent", "a", "2026-12-05T12:06:00.000Z", {
      remoteWorking: true,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: ThreadId.make("mid-agent"),
        relationshipToParent: "subagent",
      },
    });
    const midAgent = thread("mid-agent", "a", "2026-12-05T12:04:00.000Z", {
      remoteWorking: true,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const resolved = resolveHaloAgentRows([parentWithCount, midAgent, nestedChild], () => []);
    expect(resolved.get(haloThreadKey(parent))?.map((row) => row.ref.threadId)).toEqual([
      midAgent.id,
      nestedChild.id,
    ]);
  });
});
