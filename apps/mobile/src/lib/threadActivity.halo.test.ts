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
