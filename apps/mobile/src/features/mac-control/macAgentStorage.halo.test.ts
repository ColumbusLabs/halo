import * as NodeCrypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  forgetMacAgentCredentials,
  hashMacAgentToken,
  isMacAgentTokenDismissed,
  loadMacAgentRecord,
  macAgentCredentialsAtom,
  saveMacAgentCredentials,
} from "./macAgentStorage.halo";

const mocks = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  files: new Map<string, string>(),
}));

const STORAGE_KEY = "halo.macAgent.v1";

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, data: string) =>
    NodeCrypto.createHash("sha256").update(data, "utf8").digest("hex"),
}));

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
  },
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => mocks.keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    mocks.keychain.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    mocks.keychain.delete(key);
  },
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));

vi.mock("../../lib/uuid", () => {
  let nextId = 0;
  return { uuidv4: () => `install-${++nextId}` };
});

vi.mock("../../lib/protectedData", () => ({
  whenProtectedDataAvailable: async () => {},
}));

describe("macAgentStorage.halo", () => {
  beforeEach(() => {
    mocks.keychain.clear();
    mocks.files.clear();
    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
  });

  it("deletes the raw bearer token on forget and retains only its SHA-256 hash", async () => {
    const secretToken = "super-secret-mac-agent-token-0123456789";
    await saveMacAgentCredentials({
      baseUrl: "https://mac.tail1234.ts.net/_halo-mac",
      token: secretToken,
      label: "Dev Mac",
      source: "auto",
    });

    await forgetMacAgentCredentials();

    const rawStored = mocks.keychain.get(STORAGE_KEY) ?? "";
    expect(rawStored).not.toContain(secretToken);

    const expectedHash = await hashMacAgentToken(secretToken);
    expect(rawStored).toContain(expectedHash);

    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
    const reloaded = await loadMacAgentRecord();
    expect(reloaded).toEqual({
      credentials: null,
      dismissedTokenHashes: [expectedHash],
    });
    expect(await isMacAgentTokenDismissed(reloaded!, secretToken)).toBe(true);

    // Explicitly re-saving the same token clears its dismissal hash.
    await saveMacAgentCredentials({
      baseUrl: "https://mac.tail1234.ts.net/_halo-mac",
      token: secretToken,
      source: "manual",
    });
    const state = appAtomRegistry.get(macAgentCredentialsAtom);
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(state.dismissedTokenHashes).toEqual([]);
    }
  });

  it("ignores and wipes stale Keychain entries left behind by an earlier install", async () => {
    mocks.keychain.set(
      STORAGE_KEY,
      JSON.stringify({
        installId: "old-install",
        credentials: {
          baseUrl: "https://mac.tail1234.ts.net/_halo-mac",
          token: "stale-token-0123456789abcdef",
        },
        dismissedTokenHashes: [],
      }),
    );

    const record = await loadMacAgentRecord();
    expect(record).toEqual({ credentials: null, dismissedTokenHashes: [] });
    expect(mocks.keychain.has(STORAGE_KEY)).toBe(false);
  });
});
