import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../../state/atom-registry";
import { backgroundVoiceRouteAtom } from "./backgroundVoiceRoute.halo";
import { chooseVoiceDestination, voiceGrantAtom, voiceRouteAtom } from "./voiceDestination";
import { disablePhoneVoice, geminiVoice, openaiVoice } from "./phoneVoice.halo";

const mocks = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  files: new Map<string, string>(),
  failWrites: false,
  /** Holds a Keychain read open, returning what was stored when it began. */
  readGate: null as Promise<void> | null,
  reads: [] as Promise<string | null>[],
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
  getItemAsync: (key: string) => {
    const value = mocks.keychain.get(key) ?? null;
    const read = Promise.resolve(mocks.readGate).then(() => value);
    mocks.reads.push(read);
    return read;
  },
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
vi.mock("../../lib/launchSettled", () => ({ whenLaunchFresh: async () => {} }));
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
  mocks.readGate = null;
  mocks.reads.length = 0;
});

function seed(record: { enabled: boolean }, marker: string | null = "install-1") {
  mocks.keychain.set(
    geminiKey,
    JSON.stringify({ id: "install-1", apiKey: "AIzaSaved", smart: false, ...record }),
  );
  if (marker) mocks.files.set("gemini-voice-id", marker);
}

async function loaded() {
  const unmount = appAtomRegistry.mount(geminiVoice.atom);
  await vi.waitFor(() => expect(appAtomRegistry.get(geminiVoice.atom)).not.toBeNull());
  return unmount;
}

it("routes to Gemini ahead of any environment, with no connection needed", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    chooseVoiceDestination(EnvironmentId.make("desk"));
    await vi.waitFor(() => expect(appAtomRegistry.get(voiceRouteAtom)?.transcriber).toBeTruthy());
    const environment = appAtomRegistry.get(backgroundVoiceRouteAtom)!.transcriber!;

    geminiVoice.saveKey("AIzaTestKey");
    // A saved key alone never turns Gemini on.
    expect(appAtomRegistry.get(geminiVoice.atom)?.enabled).toBe(false);

    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(backgroundVoiceRouteAtom)).toBeNull();
    geminiVoice.enable();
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
    geminiVoice.saveKey("AIzaTestKey");
    geminiVoice.enable();
    chooseVoiceDestination(EnvironmentId.make("desk"));
    expect(appAtomRegistry.get(geminiVoice.atom)).toMatchObject({
      enabled: false,
      apiKey: "AIzaTestKey",
    });
    expect(appAtomRegistry.get(voiceGrantAtom)?.destination).toMatchObject({
      environmentId: "desk",
    });

    geminiVoice.enable();
    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(geminiVoice.atom)?.enabled).toBe(false);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
  } finally {
    unmount();
  }
});

it("goes back to This device when the key is removed", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    geminiVoice.saveKey("AIzaTestKey");
    geminiVoice.enable();
    expect(appAtomRegistry.get(voiceRouteAtom)).not.toBeNull();
    geminiVoice.removeKey();
    expect(appAtomRegistry.get(geminiVoice.atom)).toBeNull();
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
  } finally {
    unmount();
  }
});

it("loads the saved key and choice", async () => {
  seed({ enabled: true });
  const unmount = await loaded();
  expect(appAtomRegistry.get(geminiVoice.atom)).toMatchObject({
    apiKey: "AIzaSaved",
    enabled: true,
  });
  unmount();
});

it("ignores a key left in the Keychain by an earlier install", async () => {
  seed({ enabled: true }, null);
  const unmount = appAtomRegistry.mount(geminiVoice.atom);
  await vi.waitFor(() => expect(mocks.keychain.get(geminiKey)).toBe("null"));
  expect(appAtomRegistry.get(geminiVoice.atom)).toBeNull();
  unmount();
});

it("keeps Gemini off when another destination is chosen before the saved choice loads", async () => {
  seed({ enabled: true });
  chooseVoiceDestination(null);
  const unmount = appAtomRegistry.mount(geminiVoice.atom);
  await vi.waitFor(() => expect(JSON.parse(mocks.keychain.get(geminiKey)!).enabled).toBe(false));
  expect(appAtomRegistry.get(geminiVoice.atom)).toMatchObject({
    apiKey: "AIzaSaved",
    enabled: false,
  });
  unmount();
});

it("turns Gemini off for this session even when the Keychain write fails", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    geminiVoice.saveKey("AIzaTestKey");
    geminiVoice.enable();
    mocks.failWrites = true;
    expect(() => disablePhoneVoice()).toThrow("keychain unavailable");
    expect(appAtomRegistry.get(geminiVoice.atom)?.enabled).toBe(false);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();

    expect(() => geminiVoice.removeKey()).toThrow("keychain unavailable");
    expect(appAtomRegistry.get(geminiVoice.atom)).toBeNull();
  } finally {
    unmount();
  }
});

it("overwrites the stored key when it is removed", () => {
  geminiVoice.saveKey("AIzaTestKey");
  expect(mocks.keychain.get(geminiKey)).toContain("AIzaTestKey");
  geminiVoice.removeKey();
  expect(mocks.keychain.get(geminiKey)).toBe("null");
});

it("sends to OpenAI ahead of any environment once it is turned on", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    chooseVoiceDestination(EnvironmentId.make("desk"));
    openaiVoice.saveKey("sk-test");
    expect(appAtomRegistry.get(openaiVoice.atom)?.enabled).toBe(false);

    chooseVoiceDestination(null);
    openaiVoice.enable();
    const route = appAtomRegistry.get(voiceRouteAtom);
    expect(appAtomRegistry.get(backgroundVoiceRouteAtom)).toBe(route);
    await expect(
      route!.transcriber!.prepare({ signal: new AbortController().signal }),
    ).resolves.toMatchObject({ locale: "auto" });

    chooseVoiceDestination(EnvironmentId.make("desk"));
    expect(appAtomRegistry.get(openaiVoice.atom)).toMatchObject({
      enabled: false,
      apiKey: "sk-test",
    });
  } finally {
    unmount();
  }
});

it("keeps each provider's key apart", () => {
  geminiVoice.saveKey("AIzaTestKey");
  openaiVoice.saveKey("sk-test");
  openaiVoice.removeKey();
  expect(appAtomRegistry.get(geminiVoice.atom)?.apiKey).toBe("AIzaTestKey");
  expect(mocks.keychain.get(geminiKey)).toContain("AIzaTestKey");
  expect(mocks.keychain.get("halo.voice.openai.v1")).toBe("null");
});

it("turns every provider off even when the first Keychain write fails", () => {
  geminiVoice.saveKey("AIzaTestKey");
  openaiVoice.saveKey("sk-test");
  geminiVoice.enable();
  openaiVoice.enable();
  mocks.failWrites = true;
  expect(() => disablePhoneVoice()).toThrow("keychain unavailable");
  expect(appAtomRegistry.get(geminiVoice.atom)?.enabled).toBe(false);
  expect(appAtomRegistry.get(openaiVoice.atom)?.enabled).toBe(false);
});

it("keeps a key saved while the old one is still being read", async () => {
  seed({ enabled: true });
  let release!: () => void;
  mocks.readGate = new Promise((resolve) => {
    release = resolve;
  });
  const unmount = appAtomRegistry.mount(geminiVoice.atom);
  await vi.waitFor(() => expect(mocks.reads).toHaveLength(1));

  geminiVoice.saveKey("AIzaNewKey");
  release();
  await mocks.reads[0];

  expect(mocks.keychain.get(geminiKey)).toContain("AIzaNewKey");
  unmount();
});

it("drops the environment grant even when turning a phone provider off fails", () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    chooseVoiceDestination(EnvironmentId.make("desk"));
    openaiVoice.saveKey("sk-test");
    openaiVoice.enable();
    mocks.failWrites = true;
    expect(() => chooseVoiceDestination(null)).toThrow("keychain unavailable");
    expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
  } finally {
    unmount();
  }
});
