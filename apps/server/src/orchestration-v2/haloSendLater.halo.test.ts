import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { HaloHeldReply, HaloSendLaterAction } from "@t3tools/contracts/haloSendLater.halo";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import type * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import {
  HALO_SEND_LATER_FILE,
  HaloSendLater,
  layer as layerSendLater,
} from "./haloSendLater.halo.ts";
import type * as ThreadLaunchService from "./ThreadLaunchService.ts";
import { ThreadLaunchError } from "./ThreadLaunchService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const START = "2027-01-04T15:00:00.000Z";
const IN_AN_HOUR = "2027-01-04T16:00:00.000Z";
const threadId = ThreadId.make("thread-held");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

type HoldAction = Extract<HaloSendLaterAction, { type: "hold" }>;

const launchAction = (
  key: string,
  change: { text?: string; attachments?: ReadonlyArray<ChatAttachment> } = {},
): HoldAction => ({
  type: "hold",
  runAt: IN_AN_HOUR,
  send: {
    type: "launch",
    launch: {
      commandId: CommandId.make(`command-${key}`),
      threadId: ThreadId.make(`thread-${key}`),
      projectId: ProjectId.make("project-1"),
      title: `Title ${key}`,
      generateTitle: true,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      workspaceStrategy: { type: "root" },
      initialMessage: {
        messageId: MessageId.make(`message-${key}`),
        text: change.text ?? `Start ${key}`,
        attachments: change.attachments ?? [],
      },
    },
  },
});

const replyAction = (key: string, change: Partial<HaloHeldReply> = {}): HoldAction => ({
  type: "hold",
  runAt: IN_AN_HOUR,
  send: {
    type: "reply",
    reply: {
      commandId: CommandId.make(`command-${key}`),
      threadId,
      messageId: MessageId.make(`message-${key}`),
      text: `Reply ${key}`,
      attachments: [],
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      ...change,
    },
  },
});

/** One base folder and database, so a second `server` is a restart of the first. */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(START));
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const launches = yield* Ref.make<ReadonlyArray<ThreadLaunchService.ThreadLaunchInput>>([]);
  const launchFailure = yield* Ref.make<string | null>(null);

  const server = <A, E>(
    run: (
      tick: Effect.Effect<void>,
    ) => Effect.Effect<A, E, HaloSendLater | Layer.Success<typeof deps>>,
  ) =>
    Effect.gen(function* () {
      const due = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const scheduler: Scheduler.Scheduler["Service"] = {
        register: (name, work) =>
          name !== "halo-send-later"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(due, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      };
      const layer = layerSendLater.pipe(
        Layer.provideMerge(makeDeps(scheduler)),
        Layer.provideMerge(DocumentText.layer),
        Layer.provideMerge(ServerSettings.layerTest()),
        Layer.provideMerge(Layer.succeed(ServerConfig.ServerConfig, config)),
        Layer.provideMerge(NodeServices.layer),
      );
      return yield* run(Effect.flatten(Ref.get(due))).pipe(Effect.provide(Layer.fresh(layer)));
    });
  const makeDeps = (scheduler: Scheduler.Scheduler["Service"]) =>
    makeScheduledTaskServiceLayer({
      sql,
      scheduler,
      decorateLaunch: (real) => ({
        ...real,
        launch: (input) =>
          Effect.gen(function* () {
            yield* Ref.update(launches, (all) => [...all, input]);
            const failure = yield* Ref.get(launchFailure);
            if (failure !== null) {
              return yield* new ThreadLaunchError({
                commandId: input.commandId,
                projectId: input.projectId,
                operation: "resolve-project",
                cause: failure,
              });
            }
            return makeStubLaunchResult(input.threadId!, input);
          }),
      }),
    });
  const deps = makeDeps({ register: () => Effect.void });
  return { server, launches, launchFailure, config };
});

const held = Effect.gen(function* () {
  const service = yield* HaloSendLater;
  return Option.getOrThrow(yield* Stream.runHead(service.changes));
});
const act = (action: HaloSendLaterAction) =>
  Effect.flatMap(HaloSendLater, (service) => service.act(action));
/** The list once nothing is being sent and it has `count` messages. */
const settled = (count: number) =>
  Effect.flatMap(HaloSendLater, (service) =>
    service.changes.pipe(
      Stream.filter(
        (list) => list.length === count && list.every((item) => item.status !== "sending"),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );
const seedThread = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: EventId.make("seed:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: makeThread(threadId, now, { projectId: ProjectId.make("project-1") }),
      },
    ],
  });
});
const sentTexts = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { messages } = yield* threads.getThreadRecords(threadId, ["messages"]);
  return messages.map((message) => message.text);
});

const layerBase = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  ServerConfig.layerTest("/repo", { prefix: "halo-send-later-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

it.effect("starts a new chat at its time, after a restart, with what was chosen", () =>
  Effect.gen(function* () {
    const { server, launches } = yield* setup;
    yield* server((tick) =>
      Effect.gen(function* () {
        yield* act(launchAction("a"));
        // A client that lost the answer asks again.
        yield* act(launchAction("a"));
        yield* TestClock.setTime(Date.parse(IN_AN_HOUR) - 1);
        yield* tick;
        expect(yield* held).toMatchObject([
          { id: "message-a", startsThread: true, title: "Title a", status: "waiting" },
        ]);
      }),
    );
    expect(yield* Ref.get(launches)).toEqual([]);

    yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
    yield* server((tick) =>
      Effect.gen(function* () {
        expect(yield* held).toHaveLength(1);
        yield* tick;
        yield* settled(0);
        yield* tick;
      }),
    );
    expect(yield* Ref.get(launches)).toMatchObject([
      {
        commandId: "command-a",
        threadId: "thread-a",
        projectId: "project-1",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        initialMessage: { messageId: "message-a", text: "Start a" },
        createdBy: "user",
      },
    ]);
  }).pipe(Effect.provide(layerBase)),
);

it.effect("sends replies in order, with their permissions, and never twice", () =>
  Effect.gen(function* () {
    const { server, config } = yield* setup;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(config.stateDir, HALO_SEND_LATER_FILE);
    const beforeSending = yield* server((tick) =>
      Effect.gen(function* () {
        yield* seedThread;
        yield* act({ ...replyAction("second"), runAt: "2027-01-04T15:30:00.000Z" });
        yield* act({
          ...replyAction("first", { runtimeMode: "approval-required" }),
          runAt: "2027-01-04T15:20:00.000Z",
        });
        const saved = yield* fileSystem.readFileString(file);
        yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
        yield* tick;
        yield* settled(0);
        expect(yield* sentTexts).toEqual(["Reply first", "Reply second"]);
        return saved;
      }),
    );
    // As if the server stopped after sending and before saving that it had.
    yield* fileSystem.writeFileString(file, beforeSending);
    yield* server((tick) =>
      Effect.gen(function* () {
        expect(yield* held).toHaveLength(2);
        yield* tick;
        yield* settled(0);
        expect(yield* sentTexts).toEqual(["Reply first", "Reply second"]);
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("drops a reply whose chat was deleted", () =>
  Effect.gen(function* () {
    const { server } = yield* setup;
    yield* server((tick) =>
      Effect.gen(function* () {
        yield* seedThread;
        yield* act(replyAction("a"));
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* threads.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("command-delete"),
          threadId,
        });
        yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
        yield* tick;
        yield* settled(0);
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("keeps a message that could not be sent, and sends it again on request", () =>
  Effect.gen(function* () {
    const { server, launches, launchFailure } = yield* setup;
    yield* Ref.set(launchFailure, "Project not found.");
    yield* server((tick) =>
      Effect.gen(function* () {
        yield* act(launchAction("a"));
        yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
        yield* tick;
        const [failed] = yield* Effect.flatMap(HaloSendLater, (service) =>
          service.changes.pipe(
            Stream.filter((list) => list[0]?.status === "failed"),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          ),
        );
        expect(failed?.error).toContain("Project not found.");
        // It waits for a person instead of trying on every tick.
        yield* tick;
        expect(yield* Ref.get(launches)).toHaveLength(1);

        const id = MessageId.make("message-a");
        const again = yield* act({ type: "send-now", id }).pipe(Effect.flip);
        expect(again.message).toContain("Project not found.");
        yield* Ref.set(launchFailure, null);
        yield* act({ type: "send-now", id });
        expect(yield* held).toEqual([]);
        const commandIds = (yield* Ref.get(launches)).map((launch) => launch.commandId);
        // The server would answer a repeated id with the old refusal.
        expect(new Set(commandIds).size).toBe(3);
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("changes the text, title and time, and cancels", () =>
  Effect.gen(function* () {
    const { server, launches } = yield* setup;
    yield* server((tick) =>
      Effect.gen(function* () {
        yield* act(launchAction("a"));
        yield* act(launchAction("b"));
        yield* act({
          type: "edit",
          id: MessageId.make("message-a"),
          text: "New words",
          title: "New title",
          runAt: "2027-01-04T17:00:00.000Z",
        });
        yield* act({ type: "cancel", id: MessageId.make("message-b") });
        yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
        yield* tick;
        expect(yield* held).toMatchObject([{ text: "New words", title: "New title" }]);
        yield* TestClock.setTime(Date.parse("2027-01-04T17:00:00.000Z"));
        yield* tick;
        yield* settled(0);
        expect(yield* Ref.get(launches)).toMatchObject([
          { title: "New title", initialMessage: { text: "New words" } },
        ]);
        const gone = yield* act({ type: "cancel", id: MessageId.make("message-b") }).pipe(
          Effect.flip,
        );
        expect(gone.message).toBe("This scheduled message was already sent or cancelled.");
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("refuses what it could not send", () =>
  Effect.gen(function* () {
    const { server } = yield* setup;
    yield* server(() =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(act(launchAction("a", { text: "/logout" })))).toMatchObject({
          message: "/logout can't be sent later.",
        });
        expect(yield* Effect.flip(act(launchAction("a", { text: " " })))).toMatchObject({
          message: "Write a message first.",
        });
        expect(yield* Effect.flip(act({ ...launchAction("a"), runAt: "soon" }))).toMatchObject({
          message: "Choose a valid time.",
        });
        expect(yield* Effect.flip(act(replyAction("a")))).toMatchObject({
          message: "This chat no longer exists.",
        });
        expect(yield* held).toEqual([]);
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("keeps its own copy of uploads, and removes it on cancel", () =>
  Effect.gen(function* () {
    const { server, launches, config } = yield* setup;
    const fileSystem = yield* FileSystem.FileSystem;
    const attachment: ChatAttachment = {
      type: "file",
      id: ChatAttachmentId.make(createPendingAttachmentId("txt")),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
    };
    const pathOf = (file: ChatAttachment) =>
      resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment: file })!;
    const pendingPath = pathOf(attachment);
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(pendingPath), { recursive: true });
    const upload = fileSystem.writeFileString(pendingPath, "hello");
    const storedFiles = fileSystem
      .readDirectory(config.attachmentsDir, { recursive: true })
      .pipe(Effect.map((names) => names.filter((name) => name.includes("thread-")).length));

    yield* server((tick) =>
      Effect.gen(function* () {
        yield* upload;
        yield* act(launchAction("a", { text: "", attachments: [attachment] }));
        yield* act(launchAction("b", { attachments: [attachment] }));
        expect(yield* held).toMatchObject([
          { text: "", attachmentNames: ["notes.txt"] },
          { text: "Start b", attachmentNames: ["notes.txt"] },
        ]);
        yield* fileSystem.remove(pendingPath);
        const both = yield* storedFiles;
        yield* act({ type: "cancel", id: MessageId.make("message-b") });
        expect(yield* storedFiles).toBeLessThan(both);

        yield* TestClock.setTime(Date.parse(IN_AN_HOUR));
        yield* tick;
        yield* settled(0);
        const [launch] = yield* Ref.get(launches);
        const sent = launch!.initialMessage!.attachments[0]!;
        expect(yield* fileSystem.readFileString(pathOf(sent))).toBe("hello");
      }),
    );
  }).pipe(Effect.provide(layerBase)),
);

it.effect("keeps a copy of a file it cannot read", () =>
  Effect.gen(function* () {
    const { server, config } = yield* setup;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(config.stateDir, { recursive: true });
    yield* fileSystem.writeFileString(path.join(config.stateDir, HALO_SEND_LATER_FILE), "{broken");
    yield* server(() =>
      Effect.gen(function* () {
        expect(yield* held).toEqual([]);
        yield* act(launchAction("a"));
      }),
    );
    const names = yield* fileSystem.readDirectory(config.stateDir);
    const copy = names.find((name) => name.startsWith(`${HALO_SEND_LATER_FILE}.unreadable-`));
    expect(copy).toBeDefined();
    expect(yield* fileSystem.readFileString(path.join(config.stateDir, copy!))).toBe("{broken");
  }).pipe(Effect.provide(layerBase)),
);
