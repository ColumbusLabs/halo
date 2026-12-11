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

/** Copied pictures and videos paste into the strip, so their references leave the pasted text. */
export function haloStripOnlyContextIds(records: ReadonlyArray<unknown>): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (typeof record !== "object" || record === null || !("contextId" in record)) continue;
    const { contextId } = record;
    if (typeof contextId !== "string" || !("kind" in record)) continue;
    if (record.kind === "image") ids.add(contextId);
    else if (
      record.kind === "file" &&
      "name" in record &&
      "mimeType" in record &&
      typeof record.name === "string" &&
      typeof record.mimeType === "string" &&
      isHaloStripOnlyMedia({ type: "file", name: record.name, mimeType: record.mimeType })
    )
      ids.add(contextId);
  }
  return ids;
}

const strippedChips = new Set<string>();

/** A pasted picture or video whose chip Halo dropped; its import lands in the strip without one. */
export function rememberHaloStrippedChip(contextId: string): void {
  strippedChips.add(contextId);
}

export function isHaloStrippedChip(contextId: string): boolean {
  return strippedChips.has(contextId);
}
