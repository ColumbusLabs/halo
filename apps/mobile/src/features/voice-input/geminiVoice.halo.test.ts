import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  backgroundVoiceRouteAtom,
  chooseVoiceDestination,
  voiceGrantAtom,
  voiceRouteAtom,
} from "./voiceDestination";
import {
  disableGeminiVoice,
  enableGeminiVoice,
  geminiVoiceAtom,
  removeGeminiKey,
  saveGeminiKey,
} from "./geminiVoice.halo";

const mocks = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  files: new Map<string, string>(),
  failWrites: false,
  probe: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
}));
const geminiKey = "halo.voice.gemini.v1";
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ decodeRecording: async () => new Uint8Array([0, 0]) }),
}));
vi.mock("expo/fetch", () => ({ fetch: mocks.fetch }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///app/" },
  File: class {
    constructor(
      readonly dir: string,
      readonly name = "",
    ) {}
    get exists() {
      return mocks.files.has(this.name);
    }
    textSync() {
      const text = mocks.files.get(this.name);
      if (text === undefined) throw new Error("missing");
      return text;
    }
    writeSync(text: string) {
      mocks.files.set(this.name, text);
    }
    write(text: string) {
      return Promise.resolve().then(() => this.writeSync(text));
    }
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mocks.keychain.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (mocks.failWrites) throw new Error("keychain unavailable");
    mocks.keychain.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    mocks.keychain.delete(key);
  },
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));
vi.mock("../../lib/uuid", () => {
  let nextGrant = 0;
  return { uuidv4: () => `test-grant-${++nextGrant}` };
});
vi.mock("../../lib/protectedData", () => ({ whenProtectedDataAvailable: async () => {} }));
vi.mock("../../connection/runtime", async () => ({
  connectionAtomRuntime: Atom.runtime((await import("effect/http")).FetchHttpClient.layer),
}));
vi.mock("../../state/preferences", async () => ({
  mobilePreferencesAtom: Atom.make((await import("effect/reactivity/AsyncResult")).success({})),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: Atom.family((id: string) => {
      mocks.probe(id);
      return Atom.make({
        connection: { phase: id === "offline" ? "offline" : "connected" },
        serverConfig: {
          environment: {
            capabilities: { voiceTranscription: true, cloudVoiceTranscription: true },
          },
        },
      });
    }),
  },
}));
vi.mock("../../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(
          Option.some({
            environmentId,
            httpBaseUrl: `https://${environmentId}.test`,
            httpAuthorization: { _tag: "Bearer", token: "fixture" },
          }),
        ),
      ),
      sessionStateAtom: Atom.family((_id: string) => Atom.make(true)),
    },
    sessionHasScope: () => true,
  };
});

afterEach(() => {
  appAtomRegistry.reset();
  mocks.keychain.clear();
  mocks.files.clear();
  mocks.failWrites = false;
});

function seed(record: { enabled: boolean }, marker: string | null = "install-1") {
  mocks.keychain.set(
    geminiKey,
    JSON.stringify({ id: "install-1", apiKey: "AIzaSaved", smart: false, ...record }),
  );
  if (marker) mocks.files.set("gemini-voice-id", marker);
}

async function loaded() {
  const unmount = appAtomRegistry.mount(geminiVoiceAtom);
  await vi.waitFor(() => expect(appAtomRegistry.get(geminiVoiceAtom)).not.toBeNull());
  return unmount;
}

it("routes to Gemini ahead of any environment, with no connection needed", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    chooseVoiceDestination(EnvironmentId.make("desk"));
    expect(appAtomRegistry.get(voiceRouteAtom)?.transcriber).not.toBeNull();
    const environment = appAtomRegistry.get(backgroundVoiceRouteAtom)!.transcriber!;

    saveGeminiKey("AIzaTestKey");
    // A saved key alone never turns Gemini on.
    expect(appAtomRegistry.get(geminiVoiceAtom)?.enabled).toBe(false);

    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(backgroundVoiceRouteAtom)).toBeNull();
    enableGeminiVoice();
    expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
    const route = appAtomRegistry.get(voiceRouteAtom);
    expect(appAtomRegistry.get(backgroundVoiceRouteAtom)).toBe(route);
    await expect(
      environment.prepare({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(
      route!.transcriber!.prepare({ signal: new AbortController().signal }),
    ).resolves.toMatchObject({ locale: "auto" });
    expect(mocks.probe).not.toHaveBeenCalledWith("gemini");
  } finally {
    unmount();
  }
});

it("turns Gemini off when an environment or This device is chosen, keeping the key", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    saveGeminiKey("AIzaTestKey");
    enableGeminiVoice();
    chooseVoiceDestination(EnvironmentId.make("desk"));
    expect(appAtomRegistry.get(geminiVoiceAtom)).toMatchObject({
      enabled: false,
      apiKey: "AIzaTestKey",
    });
    expect(appAtomRegistry.get(voiceGrantAtom)?.destination).toMatchObject({
      environmentId: "desk",
    });

    enableGeminiVoice();
    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(geminiVoiceAtom)?.enabled).toBe(false);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
  } finally {
    unmount();
  }
});

it("goes back to This device when the key is removed", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    saveGeminiKey("AIzaTestKey");
    enableGeminiVoice();
    expect(appAtomRegistry.get(voiceRouteAtom)).not.toBeNull();
    removeGeminiKey();
    expect(appAtomRegistry.get(geminiVoiceAtom)).toBeNull();
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
  } finally {
    unmount();
  }
});

it("loads the saved key and choice", async () => {
  seed({ enabled: true });
  const unmount = await loaded();
  expect(appAtomRegistry.get(geminiVoiceAtom)).toMatchObject({
    apiKey: "AIzaSaved",
    enabled: true,
  });
  unmount();
});

it("ignores a key left in the Keychain by an earlier install", async () => {
  seed({ enabled: true }, null);
  const unmount = appAtomRegistry.mount(geminiVoiceAtom);
  await vi.waitFor(() => expect(mocks.keychain.get(geminiKey)).toBe("null"));
  expect(appAtomRegistry.get(geminiVoiceAtom)).toBeNull();
  unmount();
});

it("keeps Gemini off when another destination is chosen before the saved choice loads", async () => {
  seed({ enabled: true });
  chooseVoiceDestination(null);
  const unmount = appAtomRegistry.mount(geminiVoiceAtom);
  await vi.waitFor(() => expect(JSON.parse(mocks.keychain.get(geminiKey)!).enabled).toBe(false));
  expect(appAtomRegistry.get(geminiVoiceAtom)).toMatchObject({
    apiKey: "AIzaSaved",
    enabled: false,
  });
  unmount();
});

it("turns Gemini off for this session even when the Keychain write fails", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    saveGeminiKey("AIzaTestKey");
    enableGeminiVoice();
    mocks.failWrites = true;
    expect(() => disableGeminiVoice()).toThrow("keychain unavailable");
    expect(appAtomRegistry.get(geminiVoiceAtom)?.enabled).toBe(false);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();

    expect(() => removeGeminiKey()).toThrow("keychain unavailable");
    expect(appAtomRegistry.get(geminiVoiceAtom)).toBeNull();
  } finally {
    unmount();
  }
});

it("overwrites the stored key when it is removed", () => {
  saveGeminiKey("AIzaTestKey");
  expect(mocks.keychain.get(geminiKey)).toContain("AIzaTestKey");
  removeGeminiKey();
  expect(mocks.keychain.get(geminiKey)).toBe("null");
});
