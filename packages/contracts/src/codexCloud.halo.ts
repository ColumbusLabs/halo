import * as Schema from "effect/Schema";
import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const CodexCloudTarget = Schema.Struct({
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
});
export type CodexCloudTarget = typeof CodexCloudTarget.Type;

export const CodexCloudAvailability = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
  binding: Schema.optionalKey(Schema.String),
});
export type CodexCloudAvailability = typeof CodexCloudAvailability.Type;

export const CodexCloudStatus = Schema.Literals([
  "submitting",
  "running",
  "completed",
  "failed",
  "canceled",
  "needsInput",
  "uncertain",
]);
export type CodexCloudStatus = typeof CodexCloudStatus.Type;

export const CodexCloudSummary = Schema.Struct({
  ...CodexCloudTarget.fields,
  id: Schema.String,
  title: Schema.String,
  repository: Schema.String,
  environmentId: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  nativeThreadId: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
  status: CodexCloudStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archived: Schema.Boolean,
  turnId: Schema.optionalKey(Schema.String),
  canStop: Schema.Boolean,
  canSend: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String),
});
export type CodexCloudSummary = typeof CodexCloudSummary.Type;

export const CodexCloudItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["user", "assistant", "activity"]),
  text: Schema.String,
});
export type CodexCloudItem = typeof CodexCloudItem.Type;

export const CodexCloudSession = Schema.Struct({
  ...CodexCloudSummary.fields,
  items: Schema.Array(CodexCloudItem),
});
export type CodexCloudSession = typeof CodexCloudSession.Type;

export const CODEX_CLOUD_OPTION_LIMIT = 256;
export const CODEX_CLOUD_PROMPT_LIMIT = 65_536;
const identifier = TrimmedNonEmptyString.check(Schema.isMaxLength(CODEX_CLOUD_OPTION_LIMIT));
export const CodexCloudSessionRef = Schema.Struct({ id: identifier });
export const CodexCloudSendInput = Schema.Struct({
  commandId: identifier,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(CODEX_CLOUD_PROMPT_LIMIT)),
  target: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("new"),
      ...CodexCloudTarget.fields,
      repository: identifier,
      binding: identifier,
      environmentId: Schema.optionalKey(identifier),
      model: Schema.optionalKey(identifier),
    }),
    Schema.Struct({ type: Schema.Literal("existing"), ...CodexCloudSessionRef.fields }),
  ]),
});
export type CodexCloudSendInput = typeof CodexCloudSendInput.Type;

export class CodexCloudError extends Schema.TaggedError<CodexCloudError>()("CodexCloudError", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}
