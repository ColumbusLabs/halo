import {
  isDirectUploadConnection,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import {
  directFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { ServerConfig } from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

export function attachmentLimits(
  config: Pick<ServerConfig, "environment"> | null,
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
) {
  const advertised = config?.environment.capabilities.fileAttachments;
  return {
    configured: config !== null,
    fileBytes:
      advertised === undefined
        ? null
        : directFileAttachmentUploadBytes(
            advertised.maxUploadBytes,
            advertised.maxUploadBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES &&
              isDirectUploadConnection(connection, advertised.tailscalePeer),
          ),
  };
}

type Attachment = {
  readonly kind: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
};

export function attachmentSizeProblem(attachment: Attachment, fileBytes: number): string | null {
  // The document picker can return an image as a generic file.
  const limit =
    attachment.kind === "image"
      ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      : isProviderSendTurnSupportedImageMimeType(attachment.mimeType)
        ? Math.min(fileBytes, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
        : fileBytes;
  return attachment.sizeBytes > limit
    ? fileAttachmentTooLargeMessage(attachment.name, limit, m)
    : null;
}

export function uploadProblem(
  attachment: Attachment,
  limits: ReturnType<typeof attachmentLimits>,
  alreadyUploaded = false,
): string | null {
  if (attachment.kind === "image") {
    return limits.configured
      ? attachmentSizeProblem(attachment, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
      : m(msg("This server does not support image uploads."));
  }
  if (limits.fileBytes === null) return m(msg("This server does not support file attachments."));
  return alreadyUploaded ? null : attachmentSizeProblem(attachment, limits.fileBytes);
}
