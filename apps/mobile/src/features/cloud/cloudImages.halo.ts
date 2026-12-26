import type { ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import {
  releasePendingAttachmentUploads,
  uploadComposerAttachment,
} from "../../lib/attachmentUpload";
import { retainComposerAttachmentFileForPreview } from "../../lib/composerAttachmentPreviewRetention";
import {
  isFileBackedComposerAttachment,
  type DraftComposerImageAttachment,
} from "../../lib/composerImages";

// These files belong only to the Cloud screen. Keep the preview lease while the strip is mounted
// and reuse the same pending IDs after a lost receipt, even if the server already consumed them.
export function createCloudImageDraft() {
  const entries = new Map<
    DraftComposerImageAttachment,
    { release?: () => void; uploads: Map<EnvironmentId, string> }
  >();

  function remove(id?: string) {
    for (const [image, entry] of entries) {
      if (id !== undefined && image.id !== id) continue;
      entries.delete(image);
      entry.release?.();
      for (const [host, upload] of entry.uploads) {
        void releasePendingAttachmentUploads(host, [upload]).catch((error) => {
          console.warn("[codex-cloud] could not release pending upload", error);
        });
      }
    }
    return Array.from(entries.keys());
  }

  return {
    remove,
    discardUploads(host: EnvironmentId) {
      const ids: string[] = [];
      for (const { uploads } of entries.values()) {
        const id = uploads.get(host);
        if (id && uploads.delete(host)) ids.push(id);
      }
      if (ids.length) {
        void releasePendingAttachmentUploads(host, ids).catch((error) => {
          console.warn("[codex-cloud] could not release pending uploads", error);
        });
      }
    },
    add(images: readonly DraftComposerImageAttachment[]) {
      for (const image of images) {
        entries.set(image, {
          ...(isFileBackedComposerAttachment(image)
            ? { release: retainComposerAttachmentFileForPreview(image) }
            : {}),
          uploads: new Map(),
        });
      }
      return Array.from(entries.keys());
    },
    async upload(host: EnvironmentId) {
      const items = Array.from(entries.entries());
      const settled = await Promise.allSettled(
        items.map(async ([image, { uploads }]) => {
          const existing = uploads.get(host);
          const id = existing ?? (await Effect.runPromise(uploadComposerAttachment(host, image)));
          uploads.set(host, id);
          const { type, name, mimeType, sizeBytes } = image;
          return { type, id, name, mimeType, sizeBytes } satisfies ChatImageAttachment;
        }),
      );
      const references: ChatImageAttachment[] = [];
      for (const result of settled) {
        if (result.status === "rejected") throw result.reason;
        references.push(result.value);
      }
      return references;
    },
  };
}
