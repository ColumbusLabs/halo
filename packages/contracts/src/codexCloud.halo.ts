import * as Schema from "effect/Schema";
import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ChatImageAttachment,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "./chatAttachment.ts";

// Codex Cloud caps the serialized image-bearing turn at 3.75 MiB. Leave room for
// its envelope and account for base64 padding separately for every image.
export function codexCloudImageError(
  images: ReadonlyArray<Pick<ChatImageAttachment, "mimeType" | "sizeBytes">>,
  text = "",
): string | undefined {
  if (images.length === 0) return;
  if (images.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS)
    return `Attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} images.`;
  let bytes = new TextEncoder().encode(JSON.stringify(text)).length + 16 * 1024;
  for (const { mimeType, sizeBytes } of images) {
    if (
      !isProviderSendTurnSupportedImageMimeType(mimeType) ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes <= 0
    )
      return "Choose a PNG, JPEG, GIF or WebP image for Codex Cloud.";
    bytes += Math.ceil(sizeBytes / 3) * 4 + mimeType.length + 128;
  }
  if (bytes > 3.75 * 1024 * 1024)
    return "Codex Cloud limits encoded messages with images to 3.75 MiB. Use smaller or fewer images.";
}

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
  imageNames: Schema.optionalKey(Schema.Array(Schema.String)),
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
  images: Schema.optionalKey(
    Schema.Array(ChatImageAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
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
