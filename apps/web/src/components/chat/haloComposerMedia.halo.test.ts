import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  type ComposerFileAttachment,
  partializeComposerDraftStoreState,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { fileContextReference } from "../../lib/composerContextRecords";
import { reconcileAttachmentContextReferences } from "./composerContextUndo";
import { importPastedComposerText } from "../composerInlineTokenPaste";
import { isHaloStripOnlyMedia } from "./haloComposerMedia.halo";

const file = (id: string, name: string, mimeType: string): ComposerFileAttachment => ({
  type: "file",
  id,
  name,
  mimeType,
  sizeBytes: 3,
  file: new File(["abc"], name, { type: mimeType }),
});

const video = file("clip", "Screen Recording.mov", "video/quicktime");
const document = file("report", "report.pdf", "application/pdf");

describe("isHaloStripOnlyMedia", () => {
  it("keeps pictures and videos in the strip", () => {
    expect(isHaloStripOnlyMedia({ type: "image" })).toBe(true);
    expect(isHaloStripOnlyMedia(video)).toBe(true);
    expect(isHaloStripOnlyMedia(file("a", "clip.mp4", "application/octet-stream"))).toBe(true);
    expect(isHaloStripOnlyMedia(file("b", "clip.webm", ""))).toBe(true);
  });

  it("treats everything else staged as a file as a document", () => {
    expect(isHaloStripOnlyMedia(document)).toBe(false);
    expect(isHaloStripOnlyMedia(file("c", "notes.txt", "text/plain"))).toBe(false);
    expect(isHaloStripOnlyMedia(file("d", "logo.svg", "image/svg+xml"))).toBe(false);
    expect(isHaloStripOnlyMedia(file("e", "photo.dng", "image/x-adobe-dng"))).toBe(false);
  });
});

describe("unchipped media", () => {
  it("stays attached when the prompt changes, unlike an unchipped document", () => {
    const changes = reconcileAttachmentContextReferences({
      referencedContextIds: new Set(),
      files: [video, document],
      images: [],
      previewAnnotations: [],
      retained: {
        files: new Map(),
        previewAnnotations: new Map(),
        restoredQueuedImageIds: new Set(),
      },
    });

    expect(changes.filesToRemove).toEqual([document.id]);
  });

  it("stays on a queued message whose video chip was deleted", () => {
    const queued = (attachment: ComposerFileAttachment) => ({
      attachment: {
        type: "file" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
      contextIds: [ComposerContextId.make(fileContextReference(attachment).contextId)],
    });
    const changes = reconcileAttachmentContextReferences({
      referencedContextIds: new Set(),
      files: [],
      images: [],
      previewAnnotations: [],
      queuedAttachments: [queued(video), queued(document)],
      retained: {
        files: new Map(),
        previewAnnotations: new Map(),
        restoredQueuedImageIds: new Set(),
      },
    });

    expect(changes.queuedAttachmentIdsToRemove).toEqual([document.id]);
  });

  it("gets no chip from the draft, when added or when the draft reloads", () => {
    const store = useComposerDraftStore.getState();
    const target = scopeThreadRef(EnvironmentId.make("halo-media"), ThreadId.make("thread"));
    using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };

    store.addFiles(target, [video, document], { appendReference: true });

    const documentOnly = [fileContextReference(document).contextId];
    const prompt = () => useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
    expect(collectInlineContextIds(prompt())).toEqual(documentOnly);

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const reloaded = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getState(),
    );
    const draft = Object.values(reloaded.draftsByThreadKey).find((candidate) =>
      candidate.files.some((attached) => attached.id === video.id),
    );
    expect(draft?.files.map((attached) => attached.id)).toEqual([video.id, document.id]);
    expect(collectInlineContextIds(draft?.prompt ?? "")).toEqual(documentOnly);
  });
});

describe("pasting a copied message", () => {
  const record = (id: string, name: string, mimeType: string) => ({
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make(`file-${id}`),
    label: name,
    attachmentId: id,
    name,
    mimeType,
    sizeBytes: 3,
  });
  const clip = record("clip", "Screen Recording.mov", "video/quicktime");
  const report = record("report", "report.pdf", "application/pdf");
  const reference = (entry: ReturnType<typeof record>) => formatComposerContextReference(entry);
  const paste = (text: string, records: ReadonlyArray<ReturnType<typeof record>>) =>
    importPastedComposerText(
      {
        text,
        context: {
          version: 1,
          source: { environmentId: EnvironmentId.make("env-1") },
          records,
        },
        hasCopiedContext: records.length > 0,
      },
      (fragment) =>
        new Map(
          fragment.records.flatMap((entry) =>
            typeof entry === "object" && entry !== null && "contextId" in entry
              ? [[String(entry.contextId), String(entry.contextId)] as const]
              : [],
          ),
        ),
    );

  it("stages a video without writing its chip into the prompt", () => {
    expect(paste(reference(clip), [clip])).toBe("");
    expect(paste(`Look ${reference(clip)} and ${reference(report)}`, [clip, report])).toBe(
      `Look  and ${reference(report)}`,
    );
  });
});
