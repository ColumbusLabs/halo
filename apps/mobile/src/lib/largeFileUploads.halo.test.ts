import { BearerConnectionTarget, RelayConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { beforeEach, vi } from "vite-plus/test";
import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";

import {
  buildIncomingShareDraft,
  selectIncomingShareAttachmentsForServer,
} from "../features/sharing/incoming-share-model";
import {
  isCurrentUploadOrigin,
  readFileUploadBytes,
  readDirectFileUploadRoute,
} from "../state/fileUploadRoute.halo";
import { resolveThreadOutboxDispatchStep } from "../state/thread-outbox-model";
import { uploadComposerAttachment } from "./attachmentUpload";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
} from "./composerAttachmentUploadQueue";
import {
  pickComposerFiles,
  pickComposerMedia,
  persistComposerAttachmentFile,
} from "./composerImages";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  mint: vi.fn(),
  remove: vi.fn(),
  copy: vi.fn(),
  upload: vi.fn(),
  size: 0,
  read: vi.fn(),
  write: vi.fn(),
  deleted: vi.fn(),
  opened: vi.fn(),
  picked: vi.fn(),
}));
vi.mock("../state/atom-registry", () => ({ appAtomRegistry: { get: mocks.get } }));
vi.mock("../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => "connection" },
  readEnvironmentScope: () => true,
}));
vi.mock("../state/server", () => ({ serverEnvironment: { configValueAtom: () => "config" } }));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../state/assets", () => ({ assetEnvironment: {} }));
vi.mock("./composerAttachmentPreviewRetention", () => ({}));
vi.mock("./uuid", () => ({ uuidv4: () => "pick-id" }));
vi.mock("@t3tools/client-runtime/state/attachments", async (load) => ({
  ...(await load<typeof import("@t3tools/client-runtime/state/attachments")>()),
  createAttachmentEnvironmentAtoms: () => ({
    createUploadUrl: { run: mocks.mint },
    remove: { run: mocks.remove },
  }),
}));
vi.mock("expo-file-system", () => ({
  Paths: { document: { uri: "file:///documents" }, cache: { uri: "file:///cache" } },
  UploadType: { BINARY_CONTENT: "binary" },
  FileMode: {},
  Directory: class {
    uri = "file:///documents/t3-composer-attachments";
    create() {}
  },
  File: class {
    readonly uri: string;
    constructor(root: string | { uri: string }, name: string) {
      this.uri = typeof root === "string" ? root : root.uri + "/" + name;
    }
    get size() {
      mocks.opened();
      return mocks.size;
    }
    create() {}
    exists = true;
    delete() {
      mocks.deleted(this.uri);
    }
    open() {
      return { readBytes: mocks.read, writeBytes: mocks.write, close() {} };
    }
    copy = mocks.copy;
    upload = mocks.upload;
  },
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: async () => {
    mocks.picked();
    return {
      canceled: false,
      assets: [{ uri: "file:///cache/data.bin", name: "data.bin", size: mocks.size }],
    };
  },
}));
vi.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: async () => {
    mocks.picked();
    return {
      canceled: false,
      assets: [
        {
          uri: "file:///cache/demo.mov",
          fileName: "demo.mov",
          type: "video",
          mimeType: "video/quicktime",
          fileSize: mocks.size,
        },
      ],
    };
  },
}));

const max = PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES;
const ordinary = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const environmentId = EnvironmentId.make("host");
const target = new BearerConnectionTarget({ environmentId, label: "Mac", connectionId: "direct" });
const direct = { target, httpBaseUrl: "https://mac.tail1234.ts.net/" };
const relay = {
  target: new RelayConnectionTarget({ environmentId, label: "Mac" }),
  httpBaseUrl: direct.httpBaseUrl,
};
const video = {
  id: "demo",
  name: "demo.mov",
  type: "file",
  mimeType: "video/quicktime",
  fileUri: "file:///documents/demo.mov",
  sizeBytes: max,
} as const;
const capability = { maxUploadBytes: max };
const serverConfig = { environment: { capabilities: { fileAttachments: capability } } };
function route(connection: typeof direct | typeof relay | null, config = serverConfig) {
  mocks.get.mockImplementation((key) =>
    key === "config" ? config : Option.fromNullishOr(connection),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  route(direct);
  mocks.size = max;
  mocks.upload.mockResolvedValue({ status: 204 });
  mocks.mint.mockReturnValue(
    Effect.succeed({ attachmentId: "pending", relativeUrl: "/api/attachments/upload/signed" }),
  );
  mocks.remove.mockReturnValue(Effect.void);
});

describe("mobile file upload limits", () => {
  it("requires both a capable server and a matching current direct origin", async () => {
    expect(await readFileUploadBytes(environmentId)).toBe(2 ** 31);
    expect(isCurrentUploadOrigin(environmentId, "https://other.tail1234.ts.net/upload")).toBe(
      false,
    );
    expect(isCurrentUploadOrigin(environmentId, "not a URL")).toBe(false);
    for (const connection of [null, relay, { ...direct, httpBaseUrl: "https://public.example" }]) {
      route(connection);
      expect(await readFileUploadBytes(environmentId)).toBe(ordinary);
    }
    route({ ...direct, httpBaseUrl: "http://desk.example.com:3773/" });
    expect(readDirectFileUploadRoute(environmentId, capability)).toBe(false);
    expect(readDirectFileUploadRoute(environmentId, { ...capability, tailscalePeer: true })).toBe(
      true,
    );
    route(direct, { environment: { capabilities: { fileAttachments: { maxUploadBytes: 77 } } } });
    expect(await readFileUploadBytes(environmentId)).toBe(77);
  });

  it("copies picker files and videos natively up to the direct limit", async () => {
    const readMaxBytes = () => readFileUploadBytes(environmentId);
    const files = () => pickComposerFiles({ existingCount: 0, maxBytes: max, readMaxBytes });
    const media = () => pickComposerMedia({ existingCount: 0, maxVideoBytes: max, readMaxBytes });
    expect(await files()).toMatchObject({
      error: null,
      files: [{ sizeBytes: max, type: "file" }],
    });
    expect((await media()).attachments[0]).toMatchObject({ sizeBytes: max, type: "file" });
    mocks.size = max + 1;
    expect((await files()).files).toHaveLength(0);
    expect((await media()).attachments).toHaveLength(0);
    expect(mocks.copy).toHaveBeenCalledTimes(2);
  });

  it("stops unknown-size streams one byte over budget and discards only the partial copy", async () => {
    mocks.size = 0;
    const budget = 2 * 1024 * 1024;
    let read = 0;
    mocks.read.mockImplementation((length: number) => {
      read += length;
      return new Uint8Array(length);
    });
    await expect(
      persistComposerAttachmentFile("content://shared/report", "report", budget),
    ).rejects.toThrow("2 MB");
    expect(read).toBe(budget + 1);
    expect(mocks.read.mock.calls.length).toBeGreaterThan(1);
    expect(mocks.deleted).toHaveBeenCalledExactlyOnceWith(
      "file:///documents/t3-composer-attachments/pick-id-report",
    );
  });

  it("rechecks the destination after each picker returns, before duplicating a large file", async () => {
    const readMaxBytes = () => readFileUploadBytes(environmentId);
    mocks.picked.mockImplementationOnce(() => route(relay));
    const files = await pickComposerFiles({ existingCount: 0, maxBytes: max, readMaxBytes });
    expect(files.error).toContain("50 MB");
    route(direct);
    mocks.picked.mockImplementationOnce(() =>
      route(direct, {
        environment: { capabilities: { fileAttachments: { maxUploadBytes: 3 * 1024 * 1024 } } },
      }),
    );
    const media = await pickComposerMedia({ existingCount: 0, maxVideoBytes: max, readMaxBytes });
    expect(media.error).toContain("3 MB");
    expect(mocks.copy).not.toHaveBeenCalled();
  });

  it.effect("rejects invalid or cross-origin upload paths even for small files", () =>
    Effect.gen(function* () {
      mocks.size = 1024;
      const paths = [
        "https://other.example/upload",
        "//other.example/upload",
        "/\\other.example/upload",
        "not a URL",
        "file:///upload",
      ];
      for (const relativeUrl of paths) {
        mocks.mint.mockReturnValueOnce(Effect.succeed({ attachmentId: "invalid", relativeUrl }));
        const send = uploadComposerAttachment(environmentId, { ...video, sizeBytes: mocks.size });
        expect(Exit.isFailure(yield* Effect.exit(send))).toBe(true);
      }
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.remove).toHaveBeenCalledTimes(paths.length);
    }),
  );

  it.effect("rejects a small upload when the host changes while opening its file", () =>
    Effect.gen(function* () {
      mocks.size = 1024;
      mocks.opened.mockImplementationOnce(() =>
        route({ ...direct, httpBaseUrl: "https://other.example/" }),
      );
      const send = uploadComposerAttachment(environmentId, { ...video, sizeBytes: mocks.size });
      expect(Exit.isFailure(yield* Effect.exit(send))).toBe(true);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.remove).toHaveBeenCalledTimes(1);
    }),
  );

  it("stages a video until a share destination is known and applies its live route", async () => {
    const readBase64 = vi.fn();
    const share = await buildIncomingShareDraft({
      id: "share",
      createdAt: "2026-12-08T12:00:00.000Z",
      payloads: [
        {
          value: video.fileUri,
          mimeType: video.mimeType,
          originalName: video.name,
          shareType: "video",
        },
      ],
      resolvedPayloads: [],
      fileReader: {
        readBase64,
        persistFile: async () => video.fileUri,
        readSize: async () => max,
        removeOwnedFile: vi.fn(),
      },
    });
    expect(readBase64).not.toHaveBeenCalled();
    expect(share.attachments[0]).toMatchObject({ sizeBytes: max });
    const input = { attachments: share.attachments, serverConfig };
    expect(selectIncomingShareAttachmentsForServer(input)).toMatchObject({
      status: "ready",
      attachments: [],
    });
    expect(selectIncomingShareAttachmentsForServer({ ...input, directRoute: true })).toMatchObject({
      status: "ready",
      attachments: share.attachments,
    });
  });

  it("keeps a direct draft in the upload queue but restores a queued send after a downgrade", () => {
    const draft = {
      environmentId,
      attachments: [video],
      serverConfig,
      states: {},
      connected: true,
    };
    const dispatch = (directRoute: boolean, maxFileUploadBytes = max) =>
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [video],
        directRoute,
        serverConfig: { maxFileUploadBytes },
      });
    expect(composerAttachmentsStillUploading({ ...draft, directRoute: true })).toBe(true);
    expect(composerAttachmentUploadBlockReason({ ...draft, directRoute: true })).toBeNull();
    expect(dispatch(true).step).toBe("send");
    expect(composerAttachmentsStillUploading(draft)).toBe(false);
    expect(composerAttachmentUploadBlockReason(draft)).toContain("50 MB");
    expect(dispatch(false).step).toBe("restore");
    expect(dispatch(true, max - 1).step).toBe("restore");
  });

  it.effect("checks the actual file size and a lower server limit before transferring", () =>
    Effect.gen(function* () {
      mocks.size = 8192;
      route(direct, {
        environment: { capabilities: { fileAttachments: { maxUploadBytes: 4096 } } },
      });
      const send = uploadComposerAttachment(environmentId, { ...video, sizeBytes: 4096 });
      expect(Exit.isFailure(yield* Effect.exit(send))).toBe(true);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.remove).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect(
    "releases a mint on route loss, blocks an indirect retry and streams after reconnect",
    () =>
      Effect.gen(function* () {
        const send = () => uploadComposerAttachment(environmentId, video);
        mocks.mint.mockImplementationOnce(() =>
          Effect.sync(() => {
            route(relay);
            return { attachmentId: "abandoned", relativeUrl: "/api/attachments/upload/signed" };
          }),
        );
        expect(Exit.isFailure(yield* Effect.exit(send()))).toBe(true);
        expect(mocks.remove).toHaveBeenCalledTimes(1);
        expect(Exit.isFailure(yield* Effect.exit(send()))).toBe(true);
        expect(mocks.mint).toHaveBeenCalledTimes(1);
        expect(mocks.upload).not.toHaveBeenCalled();
        route(direct);
        expect(yield* send()).toBe("pending");
        expect(mocks.upload).toHaveBeenCalledWith(
          direct.httpBaseUrl + "api/attachments/upload/signed",
          expect.objectContaining({ uploadType: "binary" }),
        );
      }),
  );
});
