import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShellPatch,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { diffThreadShell } from "./ShellStream.ts";

const testLayer = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect.each([true, false])(
  "projects scheduled prompts when the first prompt is scheduled: %s",
  (firstScheduled) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("halo:automation-shell");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId: providerInstanceId, model: "test-model" };
      const now = DateTime.makeUnsafe("2026-12-21T00:00:00Z");
      yield* store.apply({
        id: EventId.make("halo:automation-shell:create"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("halo:automation-shell:project"),
          title: "Scheduled run",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      for (const [index, scheduled] of [firstScheduled, !firstScheduled, false].entries()) {
        const at = DateTime.add(now, { minutes: index });
        const runId = RunId.make(`halo:automation-shell:run:${index}`);
        const messageId = MessageId.make(`halo:automation-shell:prompt:${index}`);
        yield* store.apply({
          id: EventId.make(`event:${messageId}`),
          type: "message.updated",
          threadId,
          occurredAt: at,
          payload: {
            id: messageId,
            threadId,
            runId,
            nodeId: null,
            role: "user",
            text: "Check the build",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at,
            updatedAt: at,
            ...(scheduled ? { scheduledTaskId: ScheduledTaskId.make("halo:build-check") } : {}),
          },
        });
        yield* store.apply({
          id: EventId.make(`event:${runId}`),
          type: "run.created",
          threadId,
          occurredAt: at,
          payload: {
            id: runId,
            threadId,
            ordinal: index + 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: at,
            startedAt: at,
            completedAt: at,
            checkpointId: null,
            contextHandoffId: null,
          },
        });

        const snapshot = yield* store.getShellSnapshot();
        const single = yield* store.getThreadShell(threadId);
        const projection = yield* store.getThreadProjection(threadId);
        const streamCodec = Schema.toCodecJson(OrchestrationV2ShellStreamItem);
        const compactSnapshot = yield* Schema.decodeEffect(streamCodec)(
          yield* Schema.encodeEffect(streamCodec)({
            kind: "snapshot",
            snapshot: { ...snapshot, projects: [] },
            compactShell: true,
          }),
        );
        for (const shell of [
          single,
          snapshot.threads.find((thread) => thread.id === threadId),
          compactSnapshot.kind === "snapshot"
            ? compactSnapshot.snapshot.threads.find((thread) => thread.id === threadId)
            : undefined,
          ProjectionStore.threadShellFromProjection(projection),
        ]) {
          assert.equal(shell?.automationThread, firstScheduled);
          assert.equal(shell?.latestRunAutomation, scheduled);
        }
        if (single !== null && index === 0 && scheduled) {
          const patch = diffThreadShell(
            { ...single, automationThread: false, latestRunAutomation: false },
            single,
          );
          const patchCodec = Schema.toCodecJson(OrchestrationV2ThreadShellPatch);
          assert.deepEqual(yield* Schema.encodeEffect(patchCodec)(patch!), {
            automationThread: true,
            latestRunAutomation: true,
          });
          assert.deepEqual(yield* Schema.decodeEffect(patchCodec)({ latestRunAutomation: false }), {
            latestRunAutomation: false,
          });
        }
      }
    }).pipe(Effect.provide(testLayer)),
);
