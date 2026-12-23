import { attachmentUploadError } from "@t3tools/client-runtime/state/attachment-uploads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CodexCloudSendInput } from "@t3tools/contracts/codexCloud.halo";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCodexCloud } from "./useCodexCloud.halo";

const { send, pick, upload, discard, release, config } = vi.hoisted(() => ({
  config: { haloCodexCloud: true, haloCodexCloudImages: true },
  pick: vi.fn(),
  upload: vi.fn(),
  discard: vi.fn().mockResolvedValue(undefined),
  release: vi.fn(),
  send: vi.fn<(request: { input: CodexCloudSendInput }) => Promise<unknown>>(),
}));
vi.mock("../../lib/composerImages", () => ({
  pickComposerImages: pick,
  isFileBackedComposerAttachment: () => true,
}));
vi.mock("../../lib/composerAttachmentPreviewRetention", () => ({
  retainComposerAttachmentFileForPreview: () => release,
}));
vi.mock("../../lib/attachmentUpload", () => ({
  uploadComposerAttachment: upload,
  releasePendingAttachmentUploads: discard,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("../../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const { Layer } = await import("effect");
  return { connectionAtomRuntime: Atom.runtime(Layer.empty) };
});
vi.mock("../../lib/appState", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/uuid", () => {
  let next = 0;
  return { uuidv4: () => `command-${++next}` };
});
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => config,
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => config } }));
vi.mock("../../state/server", () => ({ serverEnvironment: { configValueAtom: () => null } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => send }));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [
    { environmentId: "host", isEnabled: true, connectionState: "connected" },
  ],
}));

it("coalesces double taps and reuses a lost Cloud receipt only for an unchanged retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = EnvironmentId.make("host");
  const request = Promise.withResolvers<unknown>();
  const accepted = AsyncResult.success({ id: "session" });
  const dropped = AsyncResult.failure(Cause.interrupt());
  send
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("  "))))
    .mockResolvedValueOnce(accepted);
  let submit!: ReturnType<typeof useCodexCloud>["submit"];
  function Probe() {
    const actions = useCodexCloud(host);
    submit = actions.submit;
    return <span>{actions.error}</span>;
  }
  const input = { text: "Continue", target: { type: "existing", id: "session" } } as const;
  try {
    act(() => root.render(<Probe />));
    await act(async () => {
      const first = submit(input);
      const second = submit(input);
      expect(send).toHaveBeenCalledTimes(1);
      request.resolve(dropped);
      await Promise.all([first, second]);
    });
    expect(container.textContent).toBe("The connection dropped before this finished.");
    await act(async () => {
      await submit(input);
      await submit(input);
    });
    expect(container.textContent).toBe("The environment request failed.");
    await act(async () => {
      await submit({ ...input, text: "Instead, finish" });
    });
    expect(container.textContent).toBe("");
    const [first, retry, repeat, edited] = send.mock.calls.map(([{ input }]) => input.commandId);
    expect(send).toHaveBeenCalledTimes(4);
    expect(retry).toBe(first);
    expect(repeat).not.toBe(first);
    expect(edited).not.toBe(repeat);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps picked images through upload failure and lost receipts without sending local URLs or duplicating the task", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const host = EnvironmentId.make("host");
  const input = { text: "Review", target: { type: "existing", id: "session" } } as const;
  const image = {
    type: "image",
    id: "local",
    name: "review.png",
    mimeType: "image/png",
    sizeBytes: 123,
    fileUri: "file:///photo.png",
    previewUri: "file:///photo.png",
  };
  const other = { ...image, id: "other", name: "other.png" };
  pick.mockResolvedValueOnce({
    images: [image, other, { ...image, id: "unwanted" }],
    error: null,
  });
  upload
    .mockReturnValueOnce(Effect.succeed("first"))
    .mockReturnValueOnce(Effect.fail(attachmentUploadError(new Error("Upload interrupted"))))
    .mockReturnValueOnce(
      Effect.sync(() => {
        config.haloCodexCloudImages = false;
        return "before-downgrade";
      }),
    )
    .mockReturnValueOnce(Effect.succeed("first-reuploaded"))
    .mockReturnValueOnce(Effect.succeed("second"));
  send
    .mockClear()
    .mockResolvedValueOnce(AsyncResult.failure(Cause.interrupt()))
    .mockResolvedValueOnce(AsyncResult.success({ id: "session" }));
  let actions!: ReturnType<typeof useCodexCloud>;
  function Probe() {
    actions = useCodexCloud(host);
    return null;
  }
  try {
    act(() => root.render(<Probe />));
    await act(async () => {
      await actions.addImages();
    });
    act(() => actions.removeImage("unwanted"));
    expect(actions.images).toEqual([image, other]);
    config.haloCodexCloudImages = false;
    act(() => root.render(<Probe />));
    await act(async () => {
      await actions.submit(input);
    });
    expect(actions.error).toContain("does not support image uploads");
    config.haloCodexCloudImages = true;
    act(() => root.render(<Probe />));
    await act(async () => {
      await actions.submit({ ...input, text: "  " });
    });
    expect(upload).not.toHaveBeenCalled();
    await act(async () => {
      await actions.submit(input);
    });
    expect(actions.error).toContain("Upload interrupted");
    expect(send).not.toHaveBeenCalled();
    expect(actions.images).toEqual([image, other]);
    await act(async () => {
      await actions.submit(input);
    });
    expect(actions.error).toContain("does not support image uploads");
    expect(send).not.toHaveBeenCalled();
    expect(discard).toHaveBeenCalledWith(host, ["first", "before-downgrade"]);
    config.haloCodexCloudImages = true;
    act(() => root.render(<Probe />));
    await act(async () => {
      await actions.submit(input);
    });
    expect(actions.images).toHaveLength(2);
    expect(discard).toHaveBeenCalledTimes(1);
    await act(async () => {
      await actions.submit(input);
    });
    expect(upload).toHaveBeenCalledTimes(5);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(send.mock.calls[0]?.[0].input.images).toEqual([
      {
        type: "image",
        id: "first-reuploaded",
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
      },
      {
        type: "image",
        id: "second",
        name: other.name,
        mimeType: other.mimeType,
        sizeBytes: other.sizeBytes,
      },
    ]);
    expect(actions.images).toEqual([]);
    expect(release).toHaveBeenCalledTimes(3);
    expect(discard).toHaveBeenCalledWith(host, ["first-reuploaded"]);
    expect(discard).toHaveBeenCalledWith(host, ["second"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
