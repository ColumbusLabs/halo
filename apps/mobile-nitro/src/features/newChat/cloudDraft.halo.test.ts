import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";

import { captureCloudDraft, createCloudDraft, resolveCloudProvider } from "./cloudDraft.halo.ts";

const {
  readComposerDraft,
  readDraftAttachments,
  queueComposerDraft,
  uploadPendingImage,
  removePendingUpload,
  discardAttachmentFiles,
} = vi.hoisted(() => ({
  readComposerDraft: vi.fn<() => { text: string; records: readonly unknown[] }>(),
  readDraftAttachments: vi.fn<() => readonly unknown[]>(),
  queueComposerDraft: vi.fn(),
  uploadPendingImage: vi.fn(),
  removePendingUpload: vi.fn(),
  discardAttachmentFiles: vi.fn(),
}));

vi.mock("../../platform/native.ts", () => {
  let id = 0;
  return { randomUUID: () => `command-${++id}` };
});
vi.mock("../../state/attachmentCache.ts", () => ({ discardAttachmentFiles }));
vi.mock("../../state/composerAttachments.ts", () => ({
  readDraftAttachments,
  uploadPendingImage,
  removePendingUpload,
}));
vi.mock("../../state/composerDrafts.ts", () => ({ readComposerDraft }));
vi.mock("../thread/Composer.tsx", () => ({ queueComposerDraft }));

const params = {
  environmentId: EnvironmentId.make("host"),
  projectId: ProjectId.make("project"),
  draftThreadId: ThreadId.make("draft"),
};

const request = { target: { type: "existing" as const, id: "task" }, text: "Review this" };
const photo = {
  kind: "image" as const,
  id: "local",
  name: "screen.png",
  path: "cache/screen.png",
  thumbnailPath: "",
  mimeType: "image/png",
  sizeBytes: 42,
  width: 1,
  height: 1,
};
const image = { type: "image", name: photo.name, mimeType: photo.mimeType, sizeBytes: 42 };

it("keeps over-budget picks local even when the prompt pushes an otherwise valid image over the limit", async () => {
  uploadPendingImage.mockClear();
  const draft = createCloudDraft(params.environmentId);
  draft.add([{ ...photo, sizeBytes: 2_930_000 }]);
  expect(await draft.prepare({ ...request, text: "a".repeat(65536) })).toEqual({
    error: expect.stringContaining("3.75 MiB"),
  });
  draft.add([{ ...photo, id: "second", sizeBytes: 1_000_000 }]);
  expect(await draft.prepare(request)).toEqual({ error: expect.stringContaining("3.75 MiB") });
  expect(uploadPendingImage).not.toHaveBeenCalled();
});

it("replays lost responses without re-uploading and releases superseded or discarded references", async () => {
  removePendingUpload.mockClear();
  const draft = createCloudDraft(params.environmentId);
  draft.add([photo]);
  uploadPendingImage
    .mockResolvedValueOnce({ ...image, id: "original" })
    .mockResolvedValueOnce({ ...image, id: "edited" })
    .mockResolvedValueOnce({ ...image, id: "new" });

  const first = await draft.prepare(request);
  if (!first || "error" in first) throw new Error("First send failed");
  expect(first.images).toEqual([{ ...image, id: "original" }]);
  expect(await draft.prepare(request)).toEqual(first);
  expect(removePendingUpload).not.toHaveBeenCalled();
  const changed = await draft.prepare({ ...request, text: "Edited" });
  if (!changed || "error" in changed) throw new Error("Edited send failed");
  expect(changed.commandId).not.toBe(first.commandId);
  expect(changed.images).toEqual([{ ...image, id: "edited" }]);
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "original");

  draft.remove(photo.id);
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "edited");
  expect(await draft.prepare(request)).not.toHaveProperty("images");
  draft.add([{ ...photo, id: "other" }]);
  const replaced = await draft.prepare(request);
  if (!replaced || "error" in replaced) throw new Error("Replacement send failed");
  expect(replaced.commandId).not.toBe(first.commandId);
  expect(replaced.images).toEqual([{ ...image, id: "new" }]);
  draft.remove();
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "new");
  expect(removePendingUpload).toHaveBeenCalledTimes(3);
});

it("releases partial uploads after a failure or a late completion during unmount", async () => {
  removePendingUpload.mockClear();
  const draft = createCloudDraft(params.environmentId);
  draft.add([photo, { ...photo, id: "other" }]);
  uploadPendingImage
    .mockResolvedValueOnce({ ...image, id: "first" })
    .mockRejectedValueOnce(new Error("Offline"));
  expect(await draft.prepare(request)).toEqual({ error: "Offline" });
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "first");

  const started = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<unknown>();
  uploadPendingImage
    .mockResolvedValueOnce({ ...image, id: "second" })
    .mockImplementationOnce((_env, _photo, signal) => {
      started.resolve(signal);
      return late.promise;
    });
  const pending = draft.prepare(request);
  const signal = await started.promise;
  draft.abortTransfer();
  expect(signal.aborted).toBe(true);
  late.resolve({ ...image, id: "late" });
  expect(await pending).toBeNull();
  draft.remove();
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "second");
  expect(removePendingUpload).toHaveBeenCalledWith(params.environmentId, "late");
  expect(removePendingUpload).toHaveBeenCalledTimes(3);
  expect(discardAttachmentFiles).toHaveBeenCalledWith([photo, { ...photo, id: "other" }]);
});

it("keeps attachments and host context out of cloud prompts, including a pending chip", () => {
  readComposerDraft.mockReturnValue({ text: "Review this", records: [] });
  readDraftAttachments.mockReturnValue([{}]);
  expect(captureCloudDraft(params).text).toBeNull();
  readDraftAttachments.mockReturnValue([]);
  readComposerDraft.mockReturnValue({ text: "Review this", records: [{}] });
  expect(captureCloudDraft(params).text).toBeNull();
  readComposerDraft.mockReturnValue({ text: "Review [this](t3-context:doc)", records: [] });
  expect(captureCloudDraft(params).text).toBeNull();
});

it("clears only the accepted local draft and preserves edits or attachments made during a send", () => {
  const source = { text: "Review this", records: [] };
  readComposerDraft.mockReturnValue(source);
  readDraftAttachments.mockReturnValue([]);
  const draft = captureCloudDraft(params);
  expect(draft.text).toBe(source.text);
  draft.accepted?.("Changed in Cloud");
  readDraftAttachments.mockReturnValue([{}]);
  draft.accepted?.(source.text);
  readDraftAttachments.mockReturnValue([]);
  readComposerDraft.mockReturnValue({ ...source, text: "Changed locally" });
  draft.accepted?.(source.text);
  expect(queueComposerDraft).not.toHaveBeenCalled();

  const current = captureCloudDraft(params);
  current.accepted?.("Changed locally");
  expect(queueComposerDraft).toHaveBeenCalledWith(
    { environmentId: params.environmentId, threadId: params.draftThreadId },
    "",
  );
});

it("can default to a remaining Codex account only before entering a draft", () => {
  const work = { instanceId: ProviderInstanceId.make("work") };
  const home = { instanceId: ProviderInstanceId.make("personal") };
  expect(resolveCloudProvider([work, home], null, false)).toBeUndefined();
  expect(resolveCloudProvider([work], home.instanceId, false)).toBe(work);
  expect(resolveCloudProvider([work], home.instanceId, true)).toBeUndefined();
  expect(resolveCloudProvider([work], null, true)).toBeUndefined();
  expect(resolveCloudProvider([work, home], work.instanceId, true)).toBe(work);
});
