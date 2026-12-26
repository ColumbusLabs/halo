import { recordProjectionArrayReplacement } from "@t3tools/client-runtime/state/orchestration-v2-projection";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFeed,
  createThreadFeedCache,
  deriveThreadFeedPresentation,
  failedFeedRunIds,
  threadFeedCompactionLabels,
  type ThreadFeedLatestRun,
} from "./threadActivity";
import { m } from "../i18n/haloMessages.halo";
import type { MessageResolver } from "../i18n/messages";

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const at = (second: number) => `2026-06-20T00:00:${String(second).padStart(2, "0")}.000Z`;

function base(id: string, second: number, ordinal: number) {
  const timestamp = DateTime.makeUnsafe(at(second));
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
  };
}

function projected(item: OrchestrationV2TurnItem): OrchestrationV2ProjectedTurnItem {
  return {
    position: item.ordinal,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
}

const prompt = projected({
  ...base("prompt", 1, 0),
  type: "user_message",
  messageId: MessageId.make("message-user"),
  createdBy: "user",
  creationSource: "mobile",
  inputIntent: "turn_start",
  text: "Run checks",
  attachments: [],
});

const command = (id: string, second: number, ordinal: number) =>
  projected({
    ...base(id, second, ordinal),
    type: "command_execution",
    input: "vp check",
    output: "ok",
    exitCode: 0,
  });

const reply = (second: number, text: string, streaming = false) =>
  projected({
    ...base("reply", second, 9),
    type: "assistant_message",
    messageId: MessageId.make("message-assistant"),
    text,
    streaming,
  });

const completedRun: ThreadFeedLatestRun = {
  runId,
  status: "completed",
  startedAt: at(1),
  completedAt: at(12),
};

function recordingResolver(prefix = "") {
  const resolved: string[] = [];
  const resolve = ((message, values) => {
    const text = `${prefix}${m(message, values)}`;
    resolved.push(text);
    return text;
  }) as MessageResolver;
  return { resolve, resolved };
}

function foldLabels(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  latestRun: ThreadFeedLatestRun,
  resolve: MessageResolver,
) {
  return deriveThreadFeedPresentation(
    buildThreadFeed(rows),
    latestRun,
    new Set(),
    new Set(),
    null,
    false,
    undefined,
    undefined,
    resolve,
  ).flatMap((entry) => (entry.type === "run-fold" ? [entry.label] : []));
}

describe("settled fold labels", () => {
  it("are not formatted again while a later reply in the same turn streams", () => {
    const cache = createThreadFeedCache();
    const { resolve, resolved } = recordingResolver();
    const run = { ...completedRun, status: "running" as const, completedAt: null };
    const done = command("command", 4, 1);
    const present = (text: string) =>
      deriveThreadFeedPresentation(
        buildThreadFeed([prompt, done, reply(6, text, true)], { cache, resolve }),
        run,
        new Set(),
        new Set(),
        run.startedAt,
        false,
        cache,
        undefined,
        resolve,
      );
    const workedFor = () => resolved.filter((label) => label.startsWith("Worked for"));

    present("Checking");
    expect(workedFor()).toEqual(["Worked for 3s"]);
    const streamed = present("Checking the rest");
    expect(streamed).toContainEqual(
      expect.objectContaining({ type: "run-fold", label: "Worked for 3s" }),
    );
    expect(workedFor()).toEqual(["Worked for 3s"]);
  });

  it("update when the block gains a group or its end time changes", () => {
    const { resolve } = recordingResolver();
    const first = command("first", 4, 1);
    const second = command("second", 9, 2);
    const labels = (rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) =>
      foldLabels(rows, completedRun, resolve);

    expect(labels([prompt, first, reply(10, "Done")])).toEqual(["Worked for 3s"]);
    expect(labels([prompt, first, second, reply(10, "Done")])).toEqual(["Worked for 8s"]);
    // A reply that began before the last command finished ends the block earlier.
    expect(labels([prompt, first, second, reply(7, "Done")])).toEqual(["Worked for 6s"]);
  });

  it("say the response was stopped once the run is interrupted", () => {
    const { resolve } = recordingResolver();
    const rows = [prompt, command("command", 4, 1)];

    expect(foldLabels(rows, completedRun, resolve)).toEqual(["Worked for 11s"]);
    expect(foldLabels(rows, { ...completedRun, status: "interrupted" }, resolve)).toEqual([
      "You stopped after 11s",
    ]);
  });

  it("are formatted again for another resolver", () => {
    const rows = [prompt, command("command", 4, 1), reply(6, "Done")];

    expect(foldLabels(rows, completedRun, recordingResolver().resolve)).toEqual(["Worked for 3s"]);
    expect(foldLabels(rows, completedRun, recordingResolver("fr ").resolve)).toEqual([
      "fr Worked for fr 3s",
    ]);
  });
});

it("the live row names the running command while a Read sent with it waits its turn", () => {
  const running = { status: "running" as const, completedAt: null };
  const queuedRead = projected({
    ...base("read", 4, 2),
    ...running,
    type: "dynamic_tool",
    toolName: "Read",
    viewedImagePath: "/repo/shot.png",
    input: { file_path: "/repo/shot.png" },
  });
  const started = command("command", 4, 1);
  const feed = deriveThreadFeedPresentation(
    buildThreadFeed([
      prompt,
      { ...started, item: { ...started.item, ...running } as OrchestrationV2TurnItem },
      queuedRead,
    ]),
    { runId, ...running, startedAt: at(4) },
    new Set(),
    new Set(),
    at(4),
  );

  expect(feed.find((entry) => entry.type === "run-fold")).toMatchObject({
    currentOperation: "Running a command",
  });
});

it("keeps a pending secret request below replies that arrive after it", () => {
  const secret = (secretStatus: "pending" | "saved") =>
    projected({
      ...base("secret", 4, 1),
      status: secretStatus === "pending" ? "running" : "completed",
      type: "secret_request",
      label: "API key",
      reason: "To call the service",
      secretStatus,
    } as OrchestrationV2TurnItem);
  const order = (secretStatus: "pending" | "saved") => {
    const rows = deriveThreadFeedPresentation(
      buildThreadFeed([prompt, secret(secretStatus), reply(6, "Waiting for the key")]),
      { runId, status: "running", startedAt: at(1), completedAt: null },
      new Set(),
      new Set(),
      at(8),
    );
    return rows.flatMap((entry) =>
      entry.type === "activity-group"
        ? entry.activities.map((activity) => activity.projectedItem?.item.id ?? "")
        : entry.type === "message" && entry.message.role === "assistant"
          ? ["reply"]
          : [],
    );
  };

  expect(order("pending")).toEqual(["reply", "secret"]);
  expect(order("saved").at(-1)).toBe("reply");
});

describe("incremental streaming feed caches", () => {
  it("matches uncached presentation, failed run IDs, and compaction labels across streaming deltas and transitions", () => {
    const feedCache = createThreadFeedCache();
    const presCache = createThreadFeedCache();
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const makeUser = (
      id: string,
      msgId: string,
      rId: RunId,
      second: number,
      ordinal: number,
      text: string,
    ) =>
      projected({
        ...base(id, second, ordinal),
        runId: rId,
        type: "user_message",
        messageId: MessageId.make(msgId),
        createdBy: "user",
        creationSource: "mobile",
        inputIntent: "turn_start",
        text,
        attachments: [],
      });
    const makeAssistant = (
      id: string,
      msgId: string,
      rId: RunId,
      second: number,
      ordinal: number,
      text: string,
      streaming: boolean,
    ) =>
      projected({
        ...base(id, second, ordinal),
        runId: rId,
        status: streaming ? "running" : "completed",
        completedAt: streaming ? null : DateTime.makeUnsafe(at(second)),
        type: "assistant_message",
        messageId: MessageId.make(msgId),
        text,
        streaming,
      });

    const initialRows: OrchestrationV2ProjectedTurnItem[] = [
      makeUser("u1", "msg-u1", run1, 1, 0, "First prompt"),
      command("c1", 2, 1),
      makeAssistant("a1", "msg-a1", run1, 3, 2, "First done", false),
      makeUser("u2", "msg-u2", run2, 4, 3, "Second prompt"),
      makeAssistant("a2", "msg-a2", run2, 5, 4, "Hel", true),
    ];
    const runningRun2: ThreadFeedLatestRun = {
      runId: run2,
      status: "running",
      startedAt: at(4),
      completedAt: null,
    };

    const feed0 = buildThreadFeed(initialRows, { cache: feedCache, locale: "en" });
    const pres0 = deriveThreadFeedPresentation(
      feed0,
      runningRun2,
      new Set(),
      new Set(),
      at(4),
      false,
      presCache,
      undefined,
      undefined,
      "en",
    );
    const labels0 = threadFeedCompactionLabels(feed0);
    expect(labels0.size).toBe(0);
    expect(failedFeedRunIds(feed0, runningRun2, presCache).size).toBe(0);

    // Stream replacement at tail with projection replacement hint.
    const rows1 = initialRows.slice();
    rows1[4] = makeAssistant("a2", "msg-a2", run2, 6, 4, "Hello world", true);
    recordProjectionArrayReplacement(initialRows, rows1, 4);

    const feed1 = buildThreadFeed(rows1, { cache: feedCache, locale: "en" });
    const pres1 = deriveThreadFeedPresentation(
      feed1,
      runningRun2,
      new Set(),
      new Set(),
      at(4),
      false,
      presCache,
      undefined,
      undefined,
      "en",
    );
    const freshFeed1 = buildThreadFeed(rows1, { locale: "en" });
    const freshPres1 = deriveThreadFeedPresentation(
      freshFeed1,
      runningRun2,
      new Set(),
      new Set(),
      at(4),
      false,
      undefined,
      undefined,
      undefined,
      "en",
    );
    expect(pres1.map((row) => row.id)).toEqual(freshPres1.map((row) => row.id));
    expect(pres1.at(-2)).toMatchObject({ type: "message", message: { text: "Hello world" } });
    // Reuses the shared empty compaction map when no compaction items exist.
    expect(threadFeedCompactionLabels(feed1)).toBe(labels0);
    expect(pres0.length).toBeGreaterThan(0);

    // If presentation skips a build, the next tail delta must not hide that build's earlier edit.
    const revised = rows1.slice();
    revised[2] = makeAssistant("a1", "msg-a1", run1, 3, 2, "First revised", false);
    buildThreadFeed(revised, { cache: feedCache, locale: "en" });
    const continued = revised.slice();
    continued[4] = makeAssistant("a2", "msg-a2", run2, 7, 4, "Hello world!", true);
    recordProjectionArrayReplacement(revised, continued, 4);
    const resumed = deriveThreadFeedPresentation(
      buildThreadFeed(continued, { cache: feedCache, locale: "en" }),
      runningRun2,
      new Set(),
      new Set(),
      at(4),
      false,
      presCache,
      undefined,
      undefined,
      "en",
    );
    expect(resumed).toContainEqual(
      expect.objectContaining({
        type: "message",
        message: expect.objectContaining({ text: "First revised" }),
      }),
    );

    // Transition to failed run + top-level error item updates failedFeedRunIds accurately.
    const failedRun2: ThreadFeedLatestRun = {
      runId: run2,
      status: "failed",
      startedAt: at(4),
      completedAt: at(8),
    };
    const errorItem = projected({
      ...base("err2", 8, 5),
      runId: run2,
      status: "failed",
      type: "error",
      failure: { class: "provider_error", message: "boom" },
    } as OrchestrationV2TurnItem);
    const rows2 = [...rows1, errorItem];
    const feed2 = buildThreadFeed(rows2, { cache: feedCache, locale: "en" });
    deriveThreadFeedPresentation(
      feed2,
      failedRun2,
      new Set(),
      new Set(),
      null,
      false,
      presCache,
      undefined,
      undefined,
      "en",
    );
    expect([...failedFeedRunIds(feed2, failedRun2, presCache)]).toEqual([run2]);

    // Idle compaction arriving later invalidates the empty-compaction fast path.
    const run3 = RunId.make("run-3");
    const idlePrompt = projected({
      ...base("u3", 9, 6),
      runId: run3,
      type: "user_message",
      messageId: MessageId.make("msg-u3"),
      createdBy: "user",
      creationSource: "mobile",
      inputIntent: "turn_start",
      text: "/compact",
      attachments: [],
      idleCompaction: "beforeCacheExpires",
    });
    const compactionItem = projected({
      ...base("cmp3", 10, 7),
      runId: run3,
      type: "compaction",
      summary: "Compacted",
    } as OrchestrationV2TurnItem);
    const rows3 = [...rows2, idlePrompt, compactionItem];
    const feed3 = buildThreadFeed(rows3, { cache: feedCache, locale: "en" });
    const labels3 = threadFeedCompactionLabels(feed3);
    expect(labels3.size).toBe(1);
  });

  it("still retains assistant replies correctly in zen visibility mode", () => {
    const cache = createThreadFeedCache();
    const rows = [
      prompt,
      reply(3, "Progress note"),
      command("c1", 4, 2),
      projected({
        ...base("final", 6, 10),
        type: "assistant_message",
        messageId: MessageId.make("message-final"),
        text: "Final answer",
        streaming: false,
      }),
    ];
    const feed = buildThreadFeed(rows, { cache, locale: "en" });
    const zenRows = deriveThreadFeedPresentation(
      feed,
      completedRun,
      new Set(),
      new Set(),
      null,
      false,
      cache,
      { toolCallVisibility: "zen", revealedMessageId: null },
      undefined,
      "en",
    );
    const assistantTexts = zenRows.flatMap((entry) =>
      entry.type === "message" && entry.message.role === "assistant" ? [entry.message.text] : [],
    );
    expect(assistantTexts).toEqual(["Final answer"]);
  });
});
