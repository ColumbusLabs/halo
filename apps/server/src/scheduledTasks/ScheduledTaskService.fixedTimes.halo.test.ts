import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

const localAt = (hour: number, minute = 0, day = 1, second = 0) =>
  DateTime.makeZonedUnsafe(
    { year: 2026, month: 7, day, hour, minute, second, millisecond: 0 },
    { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
  );

const toUtcIso = (value: DateTime.DateTime) => DateTime.formatIso(DateTime.toUtc(value));

it.effect(
  "advertises supportsFixedTimes, normalizes on save, dispatches two separate fake runs, and supports pause/resume",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(localAt(7, 0)));
      const launches = yield* Ref.make<ReadonlyArray<string>>([]);
      const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const sql = yield* SqlClient.SqlClient;

      const serviceLayer = makeScheduledTaskServiceLayer({
        sql,
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.context<Effect.Services<typeof work>>().pipe(
                  Effect.flatMap((context) =>
                    Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                  ),
                ),
        },
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
          launch: (input) =>
            Ref.update(launches, (items) => [...items, input.initialMessage?.text ?? ""]).pipe(
              Effect.as(
                makeStubLaunchResult(ThreadId.make(`thread-fixed-${input.commandId}`), input),
              ),
            ),
        }),
      });

      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;

        // Advertise fixed_times support in list().
        const emptyList = yield* service.list();
        expect(emptyList.supportsFixedTimes).toBe(true);

        // Save unordered, unpadded, duplicate fixed_times and verify normalization + single row.
        const { task: saved } = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Twice daily check",
            prompt: "Harmless fake check",
            enabled: true,
            schedule: { type: "fixed_times", timesOfDay: ["14:37", "7:37", "14:37"] },
            projectId: "project-fixed-times",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        expect(saved.schedule).toEqual({
          type: "fixed_times",
          timesOfDay: ["07:37", "14:37"],
        });
        expect(saved.nextRunAt).toBe(toUtcIso(localAt(7, 37)));

        // Single distinct time collapses to fixed_time.
        const { task: collapsed } = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Single distinct",
            prompt: "Collapsed",
            enabled: true,
            schedule: { type: "fixed_times", timesOfDay: ["9:00", "09:00"] },
            projectId: "project-fixed-times",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        expect(collapsed.schedule).toEqual({ type: "fixed_time", timeOfDay: "09:00" });
        yield* service.delete({ id: collapsed.id });

        // Title-only edit preserves nextRunAt.
        const { task: renamed } = yield* service.upsert(
          yield* decodeUpsertInput({
            id: saved.id,
            requireExisting: true,
            title: "Twice daily check (renamed)",
            prompt: "Harmless fake check",
            enabled: true,
            schedule: { type: "fixed_times", timesOfDay: ["14:37", "07:37"] },
            projectId: "project-fixed-times",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        expect(renamed.nextRunAt).toBe(toUtcIso(localAt(7, 37)));

        const runPollUntilSettled = (expectedRunCount: number) =>
          Effect.gen(function* () {
            yield* Effect.flatten(Ref.get(runDueWork));
            yield* service.subscribeList().pipe(
              Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === saved.id)),
              Stream.filter(
                (current) =>
                  current !== undefined &&
                  current.lastRunStatus !== "running" &&
                  current.runCount === expectedRunCount,
              ),
              Stream.runHead,
            );
          });

        // Dispatch #1 at 07:37.
        yield* TestClock.setTime(DateTime.toEpochMillis(localAt(7, 37, 1, 5)));
        yield* runPollUntilSettled(1);
        const afterFirst = (yield* service.list()).tasks.find((item) => item.id === saved.id);
        expect(yield* Ref.get(launches)).toEqual(["Harmless fake check"]);
        expect(afterFirst?.runCount).toBe(1);
        expect(afterFirst?.nextRunAt).toBe(toUtcIso(localAt(14, 37, 1)));

        // Dispatch #2 at 14:37 from the same saved task.
        yield* TestClock.setTime(DateTime.toEpochMillis(localAt(14, 37, 1, 5)));
        yield* runPollUntilSettled(2);
        const afterSecond = (yield* service.list()).tasks.find((item) => item.id === saved.id);
        expect(yield* Ref.get(launches)).toEqual(["Harmless fake check", "Harmless fake check"]);
        expect(afterSecond?.runCount).toBe(2);
        expect(afterSecond?.nextRunAt).toBe(toUtcIso(localAt(7, 37, 2)));

        // Pause clears nextRunAt; passing 07:37 on day 2 does not dispatch; resume schedules 14:37.
        const { task: paused } = yield* service.setEnabled({ id: saved.id, enabled: false });
        expect(paused.enabled).toBe(false);
        expect(paused.nextRunAt).toBeNull();

        yield* TestClock.setTime(DateTime.toEpochMillis(localAt(8, 0, 2)));
        yield* Effect.flatten(Ref.get(runDueWork));
        expect(yield* Ref.get(launches)).toHaveLength(2);

        const { task: resumed } = yield* service.setEnabled({ id: saved.id, enabled: true });
        expect(resumed.enabled).toBe(true);
        expect(resumed.nextRunAt).toBe(toUtcIso(localAt(14, 37, 2)));
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("handles overlapping grace windows on wake-up and restart recovery with receipts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(8, 50)));
    const launches = yield* Ref.make(0);
    const sql = yield* SqlClient.SqlClient;

    const withServer = <A, E>(
      effect: Effect.Effect<A, E, ScheduledTaskService.ScheduledTaskService>,
    ) =>
      effect.pipe(
        Effect.provide(
          Layer.fresh(
            makeScheduledTaskServiceLayer({
              sql,
              decorateLaunch: (real) => ({
                ...real,
                isNonGitProject: () => Effect.succeed(false),
                launch: (input) =>
                  Ref.update(launches, (count) => count + 1).pipe(
                    Effect.as(
                      makeStubLaunchResult(
                        ThreadId.make(`thread-overlap-${input.commandId}`),
                        input,
                      ),
                    ),
                  ),
              }),
            }),
          ),
        ),
      );

    const taskId = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Overlap test",
            prompt: "Overlap prompt",
            enabled: true,
            schedule: { type: "fixed_times", timesOfDay: ["09:00", "09:05"] },
            projectId: "project-overlap",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        expect(task.nextRunAt).toBe(toUtcIso(localAt(9, 0, 1)));
        return task.id;
      }),
    );

    // Wake up at 09:07: stored 09:00 is still within grace AND 09:05 is also eligible.
    // Runs once for the latest eligible slot and advances to day 2 09:00.
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 7, 1)));
    const [afterOverlap] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );
    expect(afterOverlap?.id).toBe(taskId);
    expect(yield* Ref.get(launches)).toBe(1);
    expect(afterOverlap?.nextRunAt).toBe(toUtcIso(localAt(9, 0, 2)));

    // Wake up at 09:12 on day 2: 09:00 is missed (>10m), 09:05 is still within grace (7m).
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 12, 2)));
    const [afterMissedFirst] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );
    expect(yield* Ref.get(launches)).toBe(2);
    expect(afterMissedFirst?.nextRunAt).toBe(toUtcIso(localAt(9, 0, 3)));

    // Restart recovery: interrupted BEFORE dispatch at 09:00:01 on day 3, restarted at 09:01.
    const day3Start = localAt(9, 0, 3, 1);
    yield* sql`
        UPDATE scheduled_tasks
        SET last_run_status = 'running',
            last_run_at = ${toUtcIso(day3Start)},
            next_run_at = ${toUtcIso(localAt(9, 0, 3))}
        WHERE task_id = ${taskId}
      `;
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 1, 3)));
    const [afterRetry] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );
    expect(yield* Ref.get(launches)).toBe(3);
    expect(afterRetry?.nextRunAt).toBe(toUtcIso(localAt(9, 5, 3)));

    // Restart recovery: interrupted AFTER dispatch (accepted receipt) at 09:05:01 on day 3,
    // restarted at 09:06 -> does not re-fire 09:05, advances to day 4 09:00.
    const day3SecondStart = localAt(9, 5, 3, 1);
    yield* sql`
        UPDATE scheduled_tasks
        SET last_run_status = 'running',
            last_run_at = ${toUtcIso(day3SecondStart)},
            next_run_at = ${toUtcIso(localAt(9, 5, 3))}
        WHERE task_id = ${taskId}
      `;
    yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:${taskId}:${DateTime.toEpochMillis(day3SecondStart)}:scheduled`}, 'thread',
          'thread:accepted', 'thread.launch', ${toUtcIso(day3SecondStart)}, 1, 'accepted', NULL)
      `;
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 6, 3)));
    const [afterAccepted] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );
    expect(yield* Ref.get(launches)).toBe(3);
    expect(afterAccepted?.lastRunStatus).toBe("failed");
    expect(afterAccepted?.nextRunAt).toBe(toUtcIso(localAt(9, 0, 4)));

    // Restart recovery: interrupted AFTER dispatch at 09:00:01 on day 4, server back at 09:06 ->
    // 09:05 is a newer eligible slot, so recovery schedules and dispatches 09:05.
    const day4Start = localAt(9, 0, 4, 1);
    yield* sql`
        UPDATE scheduled_tasks
        SET last_run_status = 'running',
            last_run_at = ${toUtcIso(day4Start)},
            next_run_at = ${toUtcIso(localAt(9, 0, 4))}
        WHERE task_id = ${taskId}
      `;
    yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:${taskId}:${DateTime.toEpochMillis(day4Start)}:scheduled`}, 'thread',
          'thread:accepted-2', 'thread.launch', ${toUtcIso(day4Start)}, 1, 'accepted', NULL)
      `;
    yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 6, 4)));
    const [afterLaterSlot] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );
    expect(yield* Ref.get(launches)).toBe(4);
    expect(afterLaterSlot?.nextRunAt).toBe(toUtcIso(localAt(9, 0, 5)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps at most one queued occurrence for fixed_times on a busy bound thread", () =>
  Effect.gen(function* () {
    const startAt = localAt(8, 55);
    yield* TestClock.setTime(DateTime.toEpochMillis(startAt));

    const threadId = ThreadId.make("thread:busy-fixed-times");
    const projectId = ProjectId.make("project-busy-fixed-times");
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const sql = yield* SqlClient.SqlClient;
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as const;

    const serviceLayer = makeScheduledTaskServiceLayer({
      sql,
      adapters: [
        makeCapturingCodexAdapter(capturedTurns, {
          response: "ok",
          modelSelection,
          holdTurn: Effect.never,
        }),
      ],
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
      }),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;

      const startUtc = DateTime.toUtc(startAt);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:busy-ft:thread"),
            type: "thread.created",
            threadId,
            occurredAt: startUtc,
            payload: makeThread(threadId, startUtc, { projectId }),
          },
        ],
      });
      yield* threadManagement.sendToThread({
        commandId: CommandId.make("command:seed-busy-ft-turn"),
        projectId,
        threadId,
        messageId: MessageId.make("message:active-ft"),
        text: "Busy turn",
        attachments: [],
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        mode: "auto",
      });
      yield* effectWorker.drain();
      yield* threadManagement
        .streamStoredEventsFrom({
          threadId,
          afterSequence: 0,
          eventType: "provider-turn.updated",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.runHead,
        );

      const { task } = yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:busy-fixed-times",
          title: "Busy multi-time",
          prompt: "Check status",
          enabled: true,
          schedule: { type: "fixed_times", timesOfDay: ["09:00", "09:05"] },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );

      const pollAndWait = (expectedNext: string) =>
        Effect.gen(function* () {
          yield* Effect.flatten(Ref.get(runDueWork));
          yield* service.subscribeList().pipe(
            Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
            Stream.filter(
              (current) =>
                current !== undefined &&
                current.lastRunStatus !== "running" &&
                current.nextRunAt === expectedNext,
            ),
            Stream.runHead,
          );
        });

      yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 0, 1, 5)));
      yield* pollAndWait(toUtcIso(localAt(9, 5, 1)));

      yield* TestClock.setTime(DateTime.toEpochMillis(localAt(9, 5, 1, 5)));
      yield* pollAndWait(toUtcIso(localAt(9, 0, 2)));

      const { runs, messages } = yield* threadManagement.getThreadRecords(threadId, [
        "runs",
        "messages",
      ]);
      const queuedCount = runs
        .filter((run) => run.status === "queued")
        .map((run) => messages.find((message) => message.id === run.userMessageId))
        .filter((message) => message?.scheduledTaskId === ScheduledTaskId.make(task.id)).length;
      expect(queuedCount).toBe(1);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
