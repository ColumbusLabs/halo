import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { makeBackgroundVoiceRouteAtom } from "./backgroundDictation.halo.ts";
import { VoiceInputController, type VoiceInputControllerDependencies } from "./controller.ts";
import type { VoiceTranscriber } from "./transcription.ts";

function recording(overrides: Partial<VoiceInputControllerDependencies> = {}) {
  const recorder = {
    uri: "file:///voice.m4a",
    prepareToRecordAsync: async () => {},
    record: vi.fn(),
    stop: vi.fn(async () => {}),
  };
  const released = Promise.withResolvers<void>();
  const commitDraft = vi.fn();
  const deleteRecording = vi.fn();
  const controller = new VoiceInputController({
    recorder,
    allowBackgroundDictation: true,
    retryFailedRecording: true,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: async () => released.resolve(),
    deleteRecording,
    getTranscriber: () => ({
      prepare: async () => ({ locale: "en", transcribe: async () => "speech" }),
    }),
    readDraft: () => ({ ownerKey: "thread", text: "draft", selection: { start: 5, end: 5 } }),
    commitDraft,
    onStateChange: () => {},
    ...overrides,
  });
  return { controller, recorder, commitDraft, deleteRecording, released: released.promise };
}

it("still interrupts preparation, and finishes what it cannot keep recording", async () => {
  const preparing = recording();
  const started = preparing.controller.start();
  await preparing.controller.appMovedToBackground();
  await started;
  expect(preparing.controller.currentState.phase).toBe("error");
  expect(preparing.recorder.record).not.toHaveBeenCalled();

  const attach = vi.fn(async () => {});
  const raw = recording({ getRecordingHandler: () => attach });
  await raw.controller.start();
  await raw.controller.appMovedToBackground();
  expect(attach).toHaveBeenCalledOnce();
  expect(raw.controller.currentState.phase).toBe("idle");

  const foregroundOnly = recording({ allowBackgroundDictation: false });
  await foregroundOnly.controller.start();
  await foregroundOnly.controller.appMovedToBackground();
  expect(foregroundOnly.commitDraft).toHaveBeenCalledOnce();
  expect(foregroundOnly.controller.currentState.phase).toBe("idle");
});

it.each(["cancel", "interruption"] as const)("releases capture on %s while away", async (end) => {
  const run = recording();
  await run.controller.start();
  await run.controller.appMovedToBackground();
  expect(run.controller.currentState.phase).toBe("recording");
  if (end === "cancel") run.controller.cancel();
  else await run.controller.interruptRecording();
  await run.released;
  expect(run.controller.currentState.phase).toBe(end === "cancel" ? "idle" : "error");
  expect(run.recorder.stop).toHaveBeenCalledOnce();
  expect(run.deleteRecording).toHaveBeenCalledOnce();
  expect(run.commitDraft).not.toHaveBeenCalled();
});

it.each(["connected", "offline"] as const)(
  "keeps the file across a reconnect when Stop is pressed %s",
  async (when) => {
    const registry = AtomRegistry.make();
    const grant = Atom.make({ id: "grant" });
    const probe = Promise.withResolvers<null>();
    void probe.promise.catch(() => {});
    const stale = vi.fn(async () => "stale");
    const upload = vi.fn(async () => "speech");
    const live = Atom.make<{ transcriber: VoiceTranscriber | null }>({
      transcriber: {
        prepare: async () => ({ locale: "en", start: () => probe.promise, transcribe: stale }),
      },
    });
    const route = makeBackgroundVoiceRouteAtom(grant, live);
    const run = recording({ getTranscriber: () => registry.get(route)?.transcriber ?? null });
    const unsubscribe = registry.subscribe(route, () => run.controller.cancel());
    const reconnect = () =>
      registry.set(live, {
        transcriber: { prepare: async () => ({ locale: "en", transcribe: upload }) },
      });
    try {
      await run.controller.start();
      await run.controller.appMovedToBackground();
      registry.set(live, { transcriber: null });
      if (when === "offline") probe.reject(new Error("old connection closed"));
      if (when === "connected") reconnect();
      expect(run.controller.currentState.phase).toBe("recording");
      await Promise.all([run.controller.stop(), run.controller.stop()]);
      if (when === "offline") {
        expect(run.controller.currentState.errorAction).toBe("retry");
        expect(run.deleteRecording).not.toHaveBeenCalled();
        reconnect();
        await run.controller.start();
      }
      expect(run.recorder.record).toHaveBeenCalledOnce();
      expect(run.recorder.stop).toHaveBeenCalledOnce();
      expect(stale).not.toHaveBeenCalled();
      expect(upload).toHaveBeenCalledOnce();
      expect(run.commitDraft).toHaveBeenCalledExactlyOnceWith(
        "draft speech",
        { start: 12, end: 12 },
        expect.any(Function),
      );
      expect(run.deleteRecording).toHaveBeenCalledExactlyOnceWith(run.recorder.uri);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  },
);

it("cancels on a new grant and never rebinds the old recording to it", async () => {
  const registry = AtomRegistry.make();
  const grant = Atom.make({ id: "old" });
  const upload = vi.fn(async () => "speech");
  const live = Atom.make({
    transcriber: { prepare: async () => ({ locale: "en", transcribe: upload }) },
  });
  const route = makeBackgroundVoiceRouteAtom(grant, live);
  const run = recording({ getTranscriber: () => registry.get(route)?.transcriber ?? null });
  const unsubscribe = registry.subscribe(route, () => run.controller.cancel());
  try {
    const options = { signal: new AbortController().signal };
    const old = await registry.get(route)!.transcriber!.prepare(options);
    await run.controller.start();
    await run.controller.appMovedToBackground();
    registry.set(grant, { id: "new" });
    expect(run.controller.currentState.phase).toBe("idle");
    await run.released;
    await expect(old.transcribe(run.recorder.uri, options)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(run.deleteRecording).toHaveBeenCalledOnce();
    expect(upload).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    registry.dispose();
  }
});

it("keeps audio when a probe fails before the connection changes and refreshes it on retry", async () => {
  const registry = AtomRegistry.make();
  const probe = Promise.withResolvers<null>();
  const upload = vi.fn(async () => "speech");
  const prepare = vi
    .fn()
    .mockResolvedValueOnce({
      locale: "en",
      start: () => probe.promise,
      transcribe: () => probe.promise,
    })
    .mockResolvedValue({ locale: "en", transcribe: upload });
  const route = makeBackgroundVoiceRouteAtom(
    Atom.make({ id: "grant" }),
    Atom.make({ transcriber: { prepare } }),
  );
  const run = recording({ getTranscriber: () => registry.get(route)?.transcriber ?? null });
  try {
    await run.controller.start();
    await run.controller.appMovedToBackground();
    probe.reject(new Error("network lost"));
    await probe.promise.catch(() => {});
    expect(run.controller.currentState.phase).toBe("recording");
    await run.controller.stop();
    expect(run.controller.currentState.errorAction).toBe("retry");
    expect(run.deleteRecording).not.toHaveBeenCalled();
    await run.controller.start();
    expect(run.recorder.record).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledOnce();
    expect(run.commitDraft).toHaveBeenCalledOnce();
  } finally {
    registry.dispose();
  }
});
