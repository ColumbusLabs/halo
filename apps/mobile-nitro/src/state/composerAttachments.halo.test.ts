import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES as DIRECT,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES as STANDARD,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES as IMAGE,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { DraftAttachment } from "./composerAttachments.ts";

const mocks = vi.hoisted(() => ({
  mint: vi.fn(),
  remove: vi.fn(),
  verify: vi.fn(),
  upload: vi.fn(),
  cancel: vi.fn(),
  removeSlot: vi.fn(),
  discard: vi.fn(),
  pick: vi.fn(),
}));

vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("app-t3uikit", () => ({
  T3UIKit: class {
    pickMedia = mocks.pick;
    pickDocuments = mocks.pick;
    importAttachmentFiles = mocks.pick;
  },
}));
vi.mock("./preferences.ts", () => ({
  readPreferences: () => ({ resizeImageAttachments: true }),
}));
vi.mock("../platform/native.ts", () => ({
  randomUUID: () => "uuid",
  t3Platform: () => ({
    uploadCacheFile: mocks.upload,
    cancelUpload: mocks.cancel,
    removeCacheFiles: mocks.discard,
  }),
}));
vi.mock("../ui/uikit.ts", () => ({ showAlert: async () => {} }));
vi.mock("../i18n/messages.ts", async () => ({ m: (await import("gt-i18n")).mSource }));
vi.mock("../connection/runtime.ts", () => ({ connectionAtomRuntime: {} }));
vi.mock("./assets.ts", () => ({ assetEnvironment: {} }));
vi.mock("./registry.ts", () => ({ appAtomRegistry: registry }));
vi.mock("./environments.ts", () => ({
  environmentPresentations: { connectionPhaseAtom: () => Atom.make("reconnecting") },
}));
vi.mock("./server.ts", () => ({
  environmentSession: { preparedConnectionValueAtom: () => connection },
  readEnvironmentScope: () => true,
  serverEnvironment: { configValueAtom: () => config },
}));
vi.mock("@t3tools/client-runtime/state/attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/attachments")>()),
  createAttachmentEnvironmentAtoms: () => ({
    createUploadUrl: { run: mocks.mint },
    remove: { run: mocks.removeSlot },
  }),
  deletePendingAttachmentUpload: mocks.remove,
  verifyPersistedAttachmentUpload: mocks.verify,
}));

const environmentId = EnvironmentId.make("environment");
const target = new BearerConnectionTarget({ environmentId, label: "Desk", connectionId: "direct" });
const relay = new RelayConnectionTarget({ environmentId, label: "Relay" });
const origin = "https://desk.tail123.ts.net";
const direct = Option.some({ target, httpBaseUrl: origin });
const indirect = Option.some({ target: relay, httpBaseUrl: origin });
const registry = AtomRegistry.make();
const connection = Atom.make<Option.Option<Pick<PreparedConnection, "target" | "httpBaseUrl">>>(
  direct,
).pipe(Atom.keepAlive);
const server = (maxUploadBytes: number) => ({
  environment: { capabilities: { fileAttachments: { maxUploadBytes } } },
});
const config = Atom.make(server(DIRECT)).pipe(Atom.keepAlive);
const video: DraftAttachment = {
  id: "movie",
  kind: "video",
  path: "cache/film.mp4",
  name: "film.mp4",
  mimeType: "video/mp4",
  sizeBytes: DIRECT,
  width: 0,
  height: 0,
  thumbnailPath: "cache/thumb.jpg",
};
const picture: DraftAttachment = {
  ...video,
  id: "image",
  path: "cache/image.png",
  name: "image.png",
  kind: "image",
  sizeBytes: IMAGE,
  mimeType: "image/png",
  thumbnailPath: "",
};
const slot = { attachmentId: "uploaded", relativeUrl: "/upload" };

beforeEach(() => {
  vi.clearAllMocks();
  registry.set(connection, direct);
  registry.set(config, server(DIRECT));
  mocks.mint.mockReturnValue(Effect.succeed(slot));
  mocks.verify.mockReturnValue(Effect.succeed({ status: "verified" }));
  mocks.upload.mockResolvedValue(200);
  mocks.discard.mockResolvedValue(undefined);
});

it("streams a 2 GiB video from its cached path and sends a file reference", async () => {
  const { uploadAttachmentsForSend } = await import("./composerAttachments.ts");
  const result = await uploadAttachmentsForSend(environmentId, [video]);
  expect(result).toEqual({
    _tag: "Ready",
    references: [
      {
        type: "file",
        id: "uploaded",
        name: video.name,
        sizeBytes: DIRECT,
        mimeType: video.mimeType,
      },
    ],
  });
  expect(mocks.upload).toHaveBeenCalledWith(
    "uuid",
    origin + "/upload",
    video.path,
    video.mimeType,
    expect.any(Function),
  );
});

it("enforces negotiated, direct and relay limits before minting any upload", async () => {
  const { uploadAttachmentsForSend } = await import("./composerAttachments.ts");
  const send = (sizeBytes: number) =>
    uploadAttachmentsForSend(environmentId, [{ ...video, kind: "file", sizeBytes }]);
  registry.set(config, server(DIRECT * 2));
  expect((await send(DIRECT + 1))._tag).toBe("Failed");
  registry.set(config, server(1024));
  expect((await send(1025))._tag).toBe("Failed");
  registry.set(config, server(DIRECT));
  registry.set(connection, indirect);
  expect((await send(STANDARD + 1))._tag).toBe("Failed");
  expect(mocks.mint).not.toHaveBeenCalled();
  expect((await send(STANDARD))._tag).toBe("Ready");
});

it("drops a minted slot if the route changes, then retries over a direct connection", async () => {
  const { uploadAttachmentsForSend } = await import("./composerAttachments.ts");
  mocks.mint.mockReturnValueOnce(
    Effect.sync(() => {
      registry.set(connection, indirect);
      return slot;
    }),
  );
  expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Failed");
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.remove).toHaveBeenCalledWith(
    expect.objectContaining({ environmentId, attachmentId: slot.attachmentId }),
  );
  registry.set(connection, direct);
  expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Ready");
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it("never sends a cached file to an alternate origin supplied in an upload slot", async () => {
  const { uploadAttachmentsForSend } = await import("./composerAttachments.ts");
  mocks.mint.mockReturnValueOnce(
    Effect.succeed({ ...slot, relativeUrl: "//elsewhere.example/upload" }),
  );
  expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Failed");
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.remove).toHaveBeenCalledWith(
    expect.objectContaining({ attachmentId: slot.attachmentId }),
  );
});

it("can reuse a ready file on a relay but never re-uploads it there after expiry", async () => {
  const { uploadAttachmentsForSend, takeDraftAttachments } =
    await import("./composerAttachments.ts");
  const release = takeDraftAttachments("sent", environmentId, [video]);
  try {
    expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Ready");
    registry.set(connection, indirect);
    expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Ready");
    mocks.verify.mockReturnValueOnce(Effect.succeed({ status: "missing" }));
    expect((await uploadAttachmentsForSend(environmentId, [video]))._tag).toBe("Failed");
    expect(mocks.mint).toHaveBeenCalledTimes(1);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});

it("preserves individual and aggregate image caps, including images returned as files", async () => {
  const { uploadAttachmentsForSend } = await import("./composerAttachments.ts");
  for (const kind of ["file", "image"] as const) {
    expect(
      (await uploadAttachmentsForSend(environmentId, [{ ...picture, kind, sizeBytes: IMAGE + 1 }]))
        ._tag,
    ).toBe("Failed");
  }
  const pictures = Array.from({ length: 9 }, (_, i) => ({ ...picture, id: String(i) }));
  expect((await uploadAttachmentsForSend(environmentId, pictures))._tag).toBe("Failed");
  expect(mocks.mint).not.toHaveBeenCalled();
  expect((await uploadAttachmentsForSend(environmentId, pictures.slice(0, 8)))._tag).toBe("Ready");
});

it("uses the route after the picker closes and applies the same limits to shared files", async () => {
  const { pickDraftAttachments, readDraftAttachments, addSharedAttachmentFiles } =
    await import("./composerAttachments.ts");
  const key = "picked";
  mocks.pick.mockImplementationOnce(async () => {
    registry.set(connection, indirect);
    return { attachments: [video], failedNames: [] };
  });
  await pickDraftAttachments({ key, environmentId, source: "media", readExistingCount: () => 0 });
  expect(readDraftAttachments(key)).toHaveLength(0);
  expect(mocks.discard).toHaveBeenCalledWith(video.path);
  expect(mocks.discard).toHaveBeenCalledWith(video.thumbnailPath);
  registry.set(connection, direct);
  mocks.pick.mockResolvedValueOnce({ attachments: [video], failedNames: [] });
  const shared = await addSharedAttachmentFiles({
    key,
    environmentId,
    fileURLs: ["file:///film.mp4"],
  });
  expect(shared).toEqual({ addedCount: 1, warnings: [] });
  expect(readDraftAttachments(key)[0]?.sizeBytes).toBe(DIRECT);
});

it("turns off video selection and discards non-images for an image-only picker", async () => {
  const { pickLocalAttachments } = await import("./composerAttachments.ts");
  mocks.pick.mockResolvedValueOnce({ attachments: [video, picture], failedNames: [] });
  const picked = await pickLocalAttachments({
    readDraftCount: () => 0,
    environmentId,
    source: "media",
    imagesOnly: true,
  });
  expect(mocks.mint).not.toHaveBeenCalled();
  expect(mocks.pick).toHaveBeenCalledWith(expect.objectContaining({ includeVideos: false }));
  expect(picked.map((item) => item.kind)).toEqual(["image"]);
  expect(mocks.discard).toHaveBeenCalledWith(video.path);
});

it("cancels the native transfer and releases its minted slot when a Cloud draft closes", async () => {
  const { uploadPendingImage } = await import("./composerAttachments.ts");
  const started = Promise.withResolvers<void>();
  const native = Promise.withResolvers<number>();
  mocks.upload.mockImplementationOnce(() => {
    started.resolve();
    return native.promise;
  });
  mocks.cancel.mockImplementationOnce(() => native.reject(new Error("Cancelled")));
  mocks.removeSlot.mockReturnValueOnce(Effect.void);
  const controller = new AbortController();
  const pending = uploadPendingImage(
    environmentId,
    { ...picture, sizeBytes: 42 },
    controller.signal,
  );
  await started.promise;
  controller.abort();
  await expect(pending).rejects.toBeDefined();
  expect(mocks.cancel).toHaveBeenCalledWith("uuid");
  expect(mocks.removeSlot).toHaveBeenCalledWith(registry, {
    environmentId,
    input: { attachmentId: slot.attachmentId },
  });
});
