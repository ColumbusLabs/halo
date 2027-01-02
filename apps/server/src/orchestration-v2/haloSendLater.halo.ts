import { CommandId, type MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import {
  type HaloHeldMessage,
  HaloHeldSend,
  type HaloSendLaterAction,
  HaloSendLaterError,
} from "@t3tools/contracts/haloSendLater.halo";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  remapComposerContextAttachments,
  restoreAttachmentOnlyBootstrapPrompt,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AttachmentClaims from "./AttachmentClaims.ts";
import { isProviderSignOutPrompt } from "./CommandPolicy.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import { userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";

export const HALO_SEND_LATER_FILE = "halo-send-later.json";

const HeldRecord = Schema.Struct({
  send: HaloHeldSend,
  runAt: Schema.String,
  createdAt: Schema.String,
  /** Files copied for this message, removed with it if it is never sent. */
  claimedPaths: Schema.Array(Schema.String),
  /** Failed tries. Each one needs its own command id, or the server replays the old refusal. */
  failures: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
type HeldRecord = typeof HeldRecord.Type;

const HeldFile = Schema.Struct({ version: Schema.Literal(1), held: Schema.Array(HeldRecord) });
const RawHeldFile = Schema.fromJsonString(Schema.Struct({ held: Schema.Array(Schema.Unknown) }));
const encodeHeldFile = Schema.encodeEffect(Schema.fromJsonString(HeldFile));
const decodeRawHeldFile = Schema.decodeUnknownEffect(RawHeldFile);
const decodeHeldRecord = Schema.decodeUnknownOption(HeldRecord);

interface HeldState {
  readonly records: ReadonlyArray<HeldRecord>;
  readonly sending: ReadonlySet<MessageId>;
}

const sendError = (message: string) => new HaloSendLaterError({ message });
const NOT_HELD = "This scheduled message was already sent or cancelled.";

/** The message inside a held request; a held launch always has one (`hold` checks). */
function heldMessage(send: HaloHeldSend): {
  readonly id: MessageId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
} {
  if (send.type === "reply") return { ...send.reply, id: send.reply.messageId };
  const message = send.launch.initialMessage!;
  return { ...message, id: message.messageId!, threadId: send.launch.threadId! };
}

const recordId = (record: HeldRecord) => heldMessage(record.send).id;

function withMessage(
  send: HaloHeldSend,
  change: { readonly text?: string; readonly attachments?: ReadonlyArray<ChatAttachment> },
): HaloHeldSend {
  const apply = <M extends Pick<Extract<HaloHeldSend, { type: "reply" }>["reply"], "context">>(
    message: M & { readonly attachments: ReadonlyArray<ChatAttachment> },
  ) => {
    const context =
      change.attachments === undefined
        ? message.context
        : remapComposerContextAttachments(message.context, message.attachments, change.attachments);
    return { ...message, ...change, ...(context === undefined ? {} : { context }) };
  };
  return send.type === "reply"
    ? { ...send, reply: apply(send.reply) }
    : { ...send, launch: { ...send.launch, initialMessage: apply(send.launch.initialMessage!) } };
}

function toHeldMessage(record: HeldRecord, sending: boolean): HaloHeldMessage {
  const { send } = record;
  const message = heldMessage(send);
  return {
    id: message.id,
    startsThread: send.type === "launch",
    threadId: message.threadId,
    projectId: send.type === "launch" ? send.launch.projectId : null,
    title: send.type === "launch" ? send.launch.title : null,
    text: stripAttachmentOnlyBootstrapPrompt(message.text),
    attachmentNames: message.attachments.map((attachment) => attachment.name),
    modelSelection:
      (send.type === "launch" ? send.launch.modelSelection : send.reply.modelSelection) ?? null,
    runAt: record.runAt,
    createdAt: record.createdAt,
    status: sending ? "sending" : record.error === null ? "waiting" : "failed",
    error: sending ? null : record.error,
  };
}

const listState = (state: HeldState) =>
  state.records
    .map((record) => toHeldMessage(record, state.sending.has(recordId(record))))
    .toSorted((a, b) => a.runAt.localeCompare(b.runAt) || a.createdAt.localeCompare(b.createdAt));

/** One format, so stored times also sort as text. */
const normalizeRunAt = (runAt: string) =>
  Option.match(DateTime.make(runAt), {
    onNone: () => Effect.fail(sendError("Choose a valid time.")),
    onSome: (time) => Effect.succeed(DateTime.formatIso(time)),
  });

const validateMessage = (message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) =>
  message.text.trim().length === 0 && message.attachments.length === 0
    ? Effect.fail(sendError("Write a message first."))
    : // Signing an account out needs its own permission, checked when a person sends it.
      isProviderSignOutPrompt(message)
      ? Effect.fail(sendError("/logout can't be sent later."))
      : Effect.void;

export class HaloSendLater extends Context.Service<
  HaloSendLater,
  {
    readonly act: (action: HaloSendLaterAction) => Effect.Effect<void, HaloSendLaterError>;
    /** The held messages now and after each change, soonest first. */
    readonly changes: Stream.Stream<ReadonlyArray<HaloHeldMessage>>;
  }
>()("t3/orchestration-v2/haloSendLater.halo/HaloSendLater") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const scheduler = yield* Scheduler.Scheduler;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<
    | ThreadManagementService.ThreadManagementService
    | ThreadLaunchService.ThreadLaunchService
    | FileSystem.FileSystem
    | Path.Path
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
    | DocumentText.DocumentText
  >();
  const filePath = path.join(config.stateDir, HALO_SEND_LATER_FILE);

  const load = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(filePath))) return [];
    const { held } = yield* fileSystem
      .readFileString(filePath)
      .pipe(Effect.flatMap(decodeRawHeldFile));
    const records = held.flatMap((item) => Option.toArray(decodeHeldRecord(item)));
    if (records.length !== held.length) yield* keepUnreadableCopy;
    return records;
  });
  // The next save would drop what could not be read, so it stays beside the file.
  const keepUnreadableCopy = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const copy = `${filePath}.unreadable-${DateTime.toEpochMillis(now)}`;
    yield* fileSystem.copyFile(filePath, copy).pipe(Effect.ignore);
    yield* Effect.logWarning("Some scheduled messages could not be read", { copy });
  });
  const state = yield* SubscriptionRef.make<HeldState>({
    records: yield* load.pipe(Effect.catch(() => Effect.as(keepUnreadableCopy, []))),
    sending: new Set(),
  });
  const lock = yield* Semaphore.make(1);

  const save = (records: ReadonlyArray<HeldRecord>) =>
    encodeHeldFile({ version: 1, held: records }).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
      Effect.provideContext(context),
      Effect.tapError((cause) => Effect.logWarning("Scheduled messages were not saved", { cause })),
      Effect.mapError(() =>
        sendError("The scheduled message could not be saved on this computer."),
      ),
    );
  /** Callers hold the lock. Memory changes only once the file has. */
  const commit = (records: ReadonlyArray<HeldRecord>) =>
    save(records).pipe(
      Effect.andThen(SubscriptionRef.update(state, (current) => ({ ...current, records }))),
      Effect.uninterruptible,
    );
  const release = (record: Pick<HeldRecord, "claimedPaths">) =>
    AttachmentClaims.releaseClaimedAttachments(record.claimedPaths).pipe(
      Effect.provideContext(context),
    );
  const without = (records: ReadonlyArray<HeldRecord>, id: MessageId) =>
    records.filter((record) => recordId(record) !== id);

  const hold = Effect.fn("HaloSendLater.hold")(function* (
    action: Extract<HaloSendLaterAction, { type: "hold" }>,
  ) {
    const { send } = action;
    if (
      send.type === "launch" &&
      (send.launch.threadId === undefined || send.launch.initialMessage?.messageId === undefined)
    ) {
      return yield* sendError("A scheduled chat needs a message.");
    }
    const message = heldMessage(send);
    yield* validateMessage(message);
    const runAt = yield* normalizeRunAt(action.runAt);
    const { records } = yield* SubscriptionRef.get(state);
    // A client that lost the reply asks again with the same message.
    if (records.some((record) => recordId(record) === message.id)) return;
    if (send.type === "reply") {
      const thread = yield* threads
        .getThreadShell(message.threadId)
        .pipe(Effect.mapError(() => sendError("This chat could not be read.")));
      if (thread === null) return yield* sendError("This chat no longer exists.");
    }
    // Uploads that no message uses are swept after a day, and clients delete their own.
    const claimed = yield* AttachmentClaims.claimPendingAttachments({
      threadId: message.threadId,
      attachments: message.attachments,
    }).pipe(
      Effect.provideContext(context),
      Effect.mapError((error) => sendError(error.message)),
    );
    yield* commit([
      ...records,
      {
        send: withMessage(send, { attachments: claimed.attachments }),
        runAt,
        createdAt: DateTime.formatIso(yield* DateTime.now),
        claimedPaths: claimed.claimedPaths,
        failures: 0,
        error: null,
      },
    ]).pipe(Effect.onError(() => release(claimed)));
  });

  /** Callers hold the lock. */
  const findIdle = Effect.fnUntraced(function* (id: MessageId) {
    const { records, sending } = yield* SubscriptionRef.get(state);
    const record = records.find((candidate) => recordId(candidate) === id);
    if (record === undefined) return yield* sendError(NOT_HELD);
    if (sending.has(id)) return yield* sendError("This message is being sent now.");
    return { record, records };
  });

  const edit = Effect.fn("HaloSendLater.edit")(function* (
    action: Extract<HaloSendLaterAction, { type: "edit" }>,
  ) {
    const { record, records } = yield* findIdle(action.id);
    let next = record;
    if (action.text !== undefined) {
      const { attachments } = heldMessage(record.send);
      yield* validateMessage({ text: action.text, attachments });
      const text = restoreAttachmentOnlyBootstrapPrompt(action.text, attachments.length > 0);
      const send = withMessage(record.send, { text });
      next = {
        ...next,
        send:
          send.type === "launch" && action.title !== undefined
            ? { ...send, launch: { ...send.launch, title: action.title } }
            : send,
      };
    }
    if (action.runAt !== undefined) {
      next = { ...next, runAt: yield* normalizeRunAt(action.runAt), error: null };
    }
    yield* commit(records.map((candidate) => (candidate === record ? next : candidate)));
  });

  const cancel = Effect.fn("HaloSendLater.cancel")(function* (id: MessageId) {
    const { record, records } = yield* findIdle(id);
    yield* commit(without(records, id));
    yield* release(record);
  });

  const deliverLaunch = Effect.fnUntraced(function* (
    launch: Extract<HaloHeldSend, { type: "launch" }>["launch"],
    commandId: CommandId,
  ) {
    const { initialMessage, threadId, reuseExistingThread, generateTitle, group } = launch;
    const projectCheckStartedAt =
      launch.workspaceStrategy.type === "worktree" && launch.workspaceStrategy.baseRef === undefined
        ? DateTime.formatIso(yield* DateTime.now)
        : undefined;
    const workspaceStrategy = yield* launches.resolveClientWorkspaceStrategy({
      ...launch,
      commandId,
    });
    yield* launches.checkWorktreeBase({
      commandId,
      projectId: launch.projectId,
      workspaceStrategy,
    });
    yield* ThreadMessageIntake.launchThread({
      ...(projectCheckStartedAt === undefined ? {} : { projectCheckStartedAt }),
      commandId,
      ...(threadId === undefined ? {} : { threadId }),
      ...(reuseExistingThread === undefined ? {} : { reuseExistingThread }),
      projectId: launch.projectId,
      title: launch.title,
      ...(generateTitle === undefined ? {} : { generateTitle }),
      modelSelection: launch.modelSelection,
      runtimeMode: launch.runtimeMode,
      interactionMode: launch.interactionMode,
      workspaceStrategy,
      ...(group === undefined ? {} : { group }),
      ...(initialMessage?.messageId === undefined
        ? {}
        : {
            initialMessage: {
              messageId: initialMessage.messageId,
              text: initialMessage.text,
              attachments: initialMessage.attachments,
              ...(initialMessage.context === undefined ? {} : { context: initialMessage.context }),
            },
          }),
      createdBy: "user",
      creationSource: launch.creationSource ?? "web",
    });
  });

  const deliverReply = Effect.fnUntraced(function* (
    reply: Extract<HaloHeldSend, { type: "reply" }>["reply"],
    commandId: CommandId,
  ) {
    const { runtimeMode, interactionMode, creationSource, ...message } = reply;
    const thread = yield* threads.getThreadShell(reply.threadId);
    if (thread !== null && thread.runtimeMode !== runtimeMode) {
      yield* threads.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`${commandId}:runtime-mode`),
        threadId: reply.threadId,
        runtimeMode,
      });
    }
    if (thread !== null && thread.interactionMode !== interactionMode) {
      yield* threads.dispatch({
        type: "thread.interaction-mode.set",
        commandId: CommandId.make(`${commandId}:interaction-mode`),
        threadId: reply.threadId,
        interactionMode,
      });
    }
    yield* ThreadMessageIntake.dispatchCommand(
      {
        ...message,
        type: "message.dispatch",
        commandId,
        createdBy: "user",
        creationSource: creationSource ?? "web",
        dispatchMode: { type: "queue_after_active" },
      },
      { managesProviders: false },
    );
  });

  /** Whether the message reached its chat, as when a restart cut in right after the send. */
  const alreadySent = (message: { readonly id: MessageId; readonly threadId: ThreadId }) =>
    threads
      .getMessagesById(message.threadId, [message.id])
      .pipe(Effect.map((found) => found.has(message.id)));

  const deliver = Effect.fn("HaloSendLater.deliver")(function* (record: HeldRecord) {
    const { send, failures } = record;
    const message = heldMessage(send);
    if (yield* alreadySent(message)) return "sent" as const;
    const original = send.type === "launch" ? send.launch.commandId : send.reply.commandId;
    const commandId = failures === 0 ? original : CommandId.make(`${original}:retry:${failures}`);
    if (send.type === "launch") {
      yield* deliverLaunch(send.launch, commandId);
      return "sent" as const;
    }
    // The chat was deleted while its reply waited.
    if ((yield* threads.getThreadShell(message.threadId)) === null) return "dropped" as const;
    yield* deliverReply(send.reply, commandId);
    return "sent" as const;
  });

  /** Sends one held message. Null when it went out (or its chat is gone), else why it did not. */
  const sendOne = Effect.fn("HaloSendLater.sendOne")(function* (id: MessageId) {
    const record = yield* lock.withPermit(
      findIdle(id).pipe(
        Effect.tap(() =>
          SubscriptionRef.update(state, (current) => ({
            ...current,
            sending: new Set(current.sending).add(id),
          })),
        ),
        Effect.map(({ record }) => record),
      ),
    );
    const exit = yield* deliver(record).pipe(Effect.provideContext(context), Effect.exit);
    const reason = Exit.isSuccess(exit)
      ? null
      : (userFacingDispatchErrorMessage(Cause.squash(exit.cause)) ?? "The message was not sent.");
    if (reason !== null) {
      yield* Effect.logWarning("A scheduled message was not sent", { id, reason });
    }
    // An error after the message was stored is not a failed send.
    const arrived =
      reason === null ||
      (yield* alreadySent(heldMessage(record.send)).pipe(Effect.orElseSucceed(() => false)));
    yield* lock.withPermit(
      Effect.gen(function* () {
        const { records } = yield* SubscriptionRef.get(state);
        const next = arrived
          ? without(records, id)
          : records.map((candidate) =>
              candidate === record
                ? { ...record, failures: record.failures + 1, error: reason }
                : candidate,
            );
        // A failed save leaves the old file; `alreadySent` stops a second send after a restart.
        yield* save(next).pipe(Effect.ignore);
        yield* SubscriptionRef.update(state, (current) => {
          const sending = new Set(current.sending);
          sending.delete(id);
          return { records: next, sending };
        });
      }),
    );
    if (Exit.isSuccess(exit) && exit.value === "dropped") yield* release(record);
    return arrived ? null : reason;
  });

  const sendInOrder = (ids: ReadonlyArray<MessageId>) =>
    Effect.forEach(ids, (id) => Effect.ignore(sendOne(id)), { discard: true });

  const runDue = Effect.gen(function* () {
    const { records, sending } = yield* SubscriptionRef.get(state);
    if (records.length === 0) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    const byThread = new Map<ThreadId, MessageId[]>();
    for (const held of listState({ records, sending })) {
      if (held.status !== "waiting" || held.runAt > now) continue;
      byThread.set(held.threadId, [...(byThread.get(held.threadId) ?? []), held.id]);
    }
    // A new chat can take a while to set up; the next tick must not wait for it.
    yield* Effect.forEach(byThread.values(), (ids) => Effect.forkIn(sendInOrder(ids), scope), {
      discard: true,
    });
  });
  yield* scheduler.register("halo-send-later", runDue);

  const act = Effect.fn("HaloSendLater.act")(function* (action: HaloSendLaterAction) {
    switch (action.type) {
      case "hold":
        return yield* lock.withPermit(hold(action));
      case "edit":
        return yield* lock.withPermit(edit(action));
      case "cancel":
        return yield* lock.withPermit(cancel(action.id));
      case "send-now": {
        // Outlives the client that asked.
        const fiber = yield* Effect.forkIn(sendOne(action.id), scope);
        const reason = yield* Fiber.join(fiber);
        if (reason !== null) return yield* sendError(reason);
      }
    }
  });

  return HaloSendLater.of({
    act,
    changes: SubscriptionRef.changes(state).pipe(Stream.map(listState)),
  });
});

export const layer = Layer.effect(HaloSendLater, make);
