import { HALO_SEND_LATER_METHOD, type HaloHeldReply } from "@t3tools/contracts/haloSendLater.halo";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import { request } from "../rpc/client.ts";

/** What a held send answers; nothing has reached a thread yet. */
const HELD = { sequence: 0 };

/** Starts the chat now, or has the server hold the same request until `sendAt`. */
export const launchOrHold = Effect.fnUntraced(function* (
  sendAt: string | undefined,
  launch: OrchestrationV2ThreadLaunchInput,
) {
  if (sendAt === undefined) return yield* request(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  yield* request(HALO_SEND_LATER_METHOD, {
    type: "hold",
    runAt: sendAt,
    send: { type: "launch", launch },
  });
  return HELD;
});

/** Has the server hold a reply, with the modes the composer shows, until `sendAt`. */
export const holdReply = (
  sendAt: string,
  command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
  modes: Pick<HaloHeldReply, "runtimeMode" | "interactionMode">,
) =>
  request(HALO_SEND_LATER_METHOD, {
    type: "hold",
    runAt: sendAt,
    send: {
      type: "reply",
      reply: {
        commandId: command.commandId,
        threadId: command.threadId,
        messageId: command.messageId,
        text: command.text,
        context: command.context,
        attachments: command.attachments,
        titleSeed: command.titleSeed,
        modelSelection: command.modelSelection,
        sourcePlanRef: command.sourcePlanRef,
        freshContext: command.freshContext,
        creationSource: command.creationSource,
        ...modes,
      },
    },
  }).pipe(Effect.as(HELD));
