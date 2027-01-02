import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HALO_SEND_LATER_METHOD,
  type HaloSendLaterAction,
} from "@t3tools/contracts/haloSendLater.halo";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { startThreadTurn, type StartThreadTurnInput } from "./commands.ts";

const layerTestRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);
const RUN_AT = "2027-01-04T16:00:00.000Z";
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const turn: StartThreadTurnInput = {
  commandId: CommandId.make("command-1"),
  creationSource: "mobile",
  threadId: ThreadId.make("thread-1"),
  message: {
    messageId: MessageId.make("message-1"),
    role: "user",
    text: "Later",
    attachments: [],
  },
  modelSelection,
  titleSeed: "Later",
  runtimeMode: "approval-required",
  interactionMode: "plan",
  haloSendAt: RUN_AT,
};

const send = Effect.fnUntraced(function* (input: StartThreadTurnInput) {
  const actions: HaloSendLaterAction[] = [];
  const sentNow = () => Effect.die("sent now");
  const session = {
    client: {
      [HALO_SEND_LATER_METHOD]: (action: HaloSendLaterAction) =>
        Effect.sync(() => {
          actions.push(action);
          return {};
        }),
      [ORCHESTRATION_V2_WS_METHODS.launchThread]: sentNow,
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: sentNow,
    },
    initialConfig: Effect.succeed({ environment: { capabilities: {} } }),
  };
  const supervisor = {
    target: { environmentId: "environment-1", label: "Mac" },
    session: yield* SubscriptionRef.make(Option.some(session)),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  yield* startThreadTurn(input).pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.provide(layerTestRandom),
  );
  return actions;
});

describe("a send with a time", () => {
  it.effect("gives the server the whole new chat to hold", () =>
    Effect.gen(function* () {
      const actions = yield* send({
        ...turn,
        bootstrap: {
          createThread: {
            projectId: ProjectId.make("project-1"),
            title: "New",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "plan",
            branch: null,
            worktreePath: null,
            createdAt: RUN_AT,
          },
          prepareWorktree: { projectCwd: "/repo", baseBranch: "main" },
        },
      });
      expect(actions).toMatchObject([
        {
          type: "hold",
          runAt: RUN_AT,
          send: {
            type: "launch",
            launch: {
              threadId: "thread-1",
              projectId: "project-1",
              title: "Later",
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "plan",
              workspaceStrategy: { type: "worktree", baseRef: "main" },
              initialMessage: { messageId: "message-1", text: "Later" },
            },
          },
        },
      ]);
    }),
  );

  it.effect("gives the server a reply with the composer's modes", () =>
    Effect.gen(function* () {
      for (const dispatchMode of ["queue", "auto"] as const) {
        expect(yield* send({ ...turn, dispatchMode })).toMatchObject([
          {
            type: "hold",
            runAt: RUN_AT,
            send: {
              type: "reply",
              reply: {
                commandId: "command-1",
                threadId: "thread-1",
                messageId: "message-1",
                text: "Later",
                modelSelection,
                runtimeMode: "approval-required",
                interactionMode: "plan",
                creationSource: "mobile",
              },
            },
          },
        ]);
      }
    }),
  );
});
