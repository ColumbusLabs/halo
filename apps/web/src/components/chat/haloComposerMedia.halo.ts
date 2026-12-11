import { videoMimeType } from "@t3tools/shared/video";

/**
 * Pictures and videos show as tiles in the attachment strip, so Halo never links them from the
 * prompt (as on mobile) and keeps them when no chip names them. Everything staged as a file that
 * isn't a video, SVG and DNG included, is a document and keeps its inline reference.
 */
export function isHaloStripOnlyMedia(
  attachment:
    | { readonly type: "image" }
    | { readonly type: "file"; readonly name: string; readonly mimeType: string },
): boolean {
  return attachment.type === "image" || videoMimeType(attachment) !== null;
}
