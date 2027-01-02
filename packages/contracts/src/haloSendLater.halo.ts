import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  CommandId,
  IsoDateTime,
  MessageId,
  PlanId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchInput,
} from "./orchestrationV2.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/**
 * Halo's "send later": the server keeps the exact request a client would have sent and sends it
 * at `runAt`, so the phone can be locked or away. `ServerConfig.haloSendLater` says it is there.
 */
export const HALO_SEND_LATER_METHOD = "orchestration.haloSendLater";
export const HALO_SEND_LATER_SUBSCRIBE_METHOD = "orchestration.haloSendLaterSubscribe";

/** A reply held for an existing thread. It waits behind running work, never interrupts it. */
export const HaloHeldReply = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.String,
  context: Schema.optional(OrchestrationMessageContext),
  attachments: Schema.Array(ChatAttachment),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  sourcePlanRef: Schema.optional(Schema.Struct({ threadId: ThreadId, planId: PlanId })),
  freshContext: Schema.optional(Schema.Boolean),
  creationSource: Schema.optional(OrchestrationV2CreationSource),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
export type HaloHeldReply = typeof HaloHeldReply.Type;

export const HaloHeldSend = Schema.Union([
  Schema.Struct({ type: Schema.Literal("launch"), launch: OrchestrationV2ThreadLaunchInput }),
  Schema.Struct({ type: Schema.Literal("reply"), reply: HaloHeldReply }),
]);
export type HaloHeldSend = typeof HaloHeldSend.Type;

export const HaloSendLaterAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("hold"), runAt: IsoDateTime, send: HaloHeldSend }),
  Schema.Struct({
    type: Schema.Literal("edit"),
    id: MessageId,
    text: Schema.optionalKey(Schema.String),
    /** A new chat's title for the new text. */
    title: Schema.optionalKey(TrimmedNonEmptyString),
    runAt: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({ type: Schema.Literal("send-now"), id: MessageId }),
  Schema.Struct({ type: Schema.Literal("cancel"), id: MessageId }),
]);
export type HaloSendLaterAction = typeof HaloSendLaterAction.Type;

/** What clients show. `id` is the message's own id. */
export const HaloHeldMessage = Schema.Struct({
  id: MessageId,
  /** True when sending it starts a new chat; `threadId` does not exist until then. */
  startsThread: Schema.Boolean,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  title: Schema.NullOr(Schema.String),
  text: Schema.String,
  attachmentNames: Schema.Array(Schema.String),
  modelSelection: Schema.NullOr(ModelSelection),
  runAt: IsoDateTime,
  createdAt: IsoDateTime,
  /** `failed` stays listed with its reason until it is sent again, moved or cancelled. */
  status: Schema.Literals(["waiting", "sending", "failed"]),
  error: Schema.NullOr(Schema.String),
});
export type HaloHeldMessage = typeof HaloHeldMessage.Type;

export class HaloSendLaterError extends Schema.TaggedError<HaloSendLaterError>()(
  "HaloSendLaterError",
  { message: Schema.String },
) {}

export const HaloSendLaterRpc = Rpc.make(HALO_SEND_LATER_METHOD, {
  payload: HaloSendLaterAction,
  success: Schema.Struct({}),
  error: Schema.Union([HaloSendLaterError, EnvironmentAuthorizationError]),
});

export const HaloSendLaterSubscribeRpc = Rpc.make(HALO_SEND_LATER_SUBSCRIBE_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Array(HaloHeldMessage),
  error: EnvironmentAuthorizationError,
  stream: true,
});
