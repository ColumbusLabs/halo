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
  selectMacTargetKey,
  syncMacAgentCredentials,
} from "./macAgentStorage.halo";

const mocks = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  files: new Map<string, string>(),
  setGate: null as Promise<void> | null,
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
    if (mocks.setGate) {
      await mocks.setGate;
    }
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
    mocks.setGate = null;
    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
  });

  it("keeps the previous selection on a failed Keychain write and allows retry", async () => {
    await selectMacTargetKey("env:macbook");
    const gate = Promise.withResolvers<void>();
    mocks.setGate = gate.promise;
    const failed = expect(selectMacTargetKey("env:studio")).rejects.toThrow("locked");
    gate.reject(new Error("locked"));
    await failed;
    expect((await loadMacAgentRecord())?.selectedKey).toBe("env:macbook");
    mocks.setGate = null;
    await selectMacTargetKey("env:studio");
    expect((await loadMacAgentRecord())?.selectedKey).toBe("env:studio");
  });

  it("migrates a legacy single-credential Keychain record in place preserving install marker, dismissal hashes, and manual MacBook", async () => {
    const macbookToken = "macbook-manual-token-0123456789abcdef";
    const dismissedHash = await hashMacAgentToken("old-dismissed-token-0123456789");
    mocks.files.set("halo-mac-agent-install", "install-existing");
    mocks.keychain.set(
      STORAGE_KEY,
      JSON.stringify({
        installId: "install-existing",
        credentials: {
          baseUrl: "https://macbook.tail1234.ts.net/_halo-mac/",
          token: macbookToken,
          label: "MacBook Pro",
          source: "manual",
        },
        dismissedTokenHashes: [dismissedHash],
      }),
    );

    const record = await loadMacAgentRecord();
    expect(record).toEqual({
      entries: [
        {
          baseUrl: "https://macbook.tail1234.ts.net/_halo-mac",
          token: macbookToken,
          label: "MacBook Pro",
          source: "manual",
        },
      ],
      selectedKey: "url:https://macbook.tail1234.ts.net/_halo-mac",
      dismissedTokenHashes: [dismissedHash],
    });

    // Migrated payload is persisted in place with the same installId.
    const persisted = JSON.parse(mocks.keychain.get(STORAGE_KEY) ?? "{}") as Record<
      string,
      unknown
    >;
    expect(persisted.version).toBe(2);
    expect(persisted.installId).toBe("install-existing");
    expect(mocks.files.get("halo-mac-agent-install")).toBe("install-existing");
    expect(persisted.dismissedTokenHashes).toEqual([dismissedHash]);
  });

  it("deletes the raw bearer token on forget and retains only its SHA-256 hash", async () => {
    const secretToken = "super-secret-mac-agent-token-0123456789";
    await saveMacAgentCredentials({
      baseUrl: "https://mac.tail1234.ts.net/_halo-mac",
      token: secretToken,
      label: "Dev Mac",
      source: "auto",
    });

    await forgetMacAgentCredentials("url:https://mac.tail1234.ts.net/_halo-mac");

    const rawStored = mocks.keychain.get(STORAGE_KEY) ?? "";
    expect(rawStored).not.toContain(secretToken);

    const expectedHash = await hashMacAgentToken(secretToken);
    expect(rawStored).toContain(expectedHash);

    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
    const reloaded = await loadMacAgentRecord();
    expect(reloaded).toEqual({
      entries: [],
      selectedKey: null,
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
      expect(state.entries).toHaveLength(1);
    }
  });

  it("scopes forget to only the chosen Mac and preserves other paired Macs", async () => {
    const macbookToken = "macbook-secret-token-0123456789abcdef";
    const studioToken = "studio-secret-token-fedcba9876543210";

    await saveMacAgentCredentials({
      baseUrl: "https://macbook.tail1234.ts.net/_halo-mac",
      token: macbookToken,
      label: "MacBook Pro",
      source: "manual",
    });
    await syncMacAgentCredentials({
      baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
      token: studioToken,
      label: "Mac Studio",
      environmentId: "env-studio",
      source: "auto",
    });

    // Forget only MacBook.
    await forgetMacAgentCredentials("url:https://macbook.tail1234.ts.net/_halo-mac");

    const rawStored = mocks.keychain.get(STORAGE_KEY) ?? "";
    expect(rawStored).not.toContain(macbookToken);
    expect(rawStored).toContain(studioToken);

    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
    const reloaded = await loadMacAgentRecord();
    expect(reloaded?.entries).toEqual([
      {
        baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
        token: studioToken,
        label: "Mac Studio",
        environmentId: "env-studio",
        source: "auto",
      },
    ]);
    expect(reloaded?.selectedKey).toBe("env:env-studio");
    expect(await isMacAgentTokenDismissed(reloaded!, macbookToken)).toBe(true);
    expect(await isMacAgentTokenDismissed(reloaded!, studioToken)).toBe(false);
  });

  it("serializes concurrent saves, auto-syncs, selection changes, and forgets without losing updates", async () => {
    const firstWriteGate = Promise.withResolvers<void>();
    mocks.setGate = firstWriteGate.promise;
    const macbookToken = "macbook-secret-token-0123456789abcdef";
    const studioToken = "studio-secret-token-fedcba9876543210";
    const miniToken = "mini-secret-token-1122334455667788";

    const concurrent = Promise.all([
      saveMacAgentCredentials({
        baseUrl: "https://macbook.tail1234.ts.net/_halo-mac",
        token: macbookToken,
        label: "MacBook Pro",
        source: "manual",
      }),
      syncMacAgentCredentials({
        baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
        token: studioToken,
        label: "Mac Studio",
        environmentId: "env-studio",
        source: "auto",
      }),
      syncMacAgentCredentials({
        baseUrl: "https://mini.tail1234.ts.net/_halo-mac",
        token: miniToken,
        label: "Mac mini",
        environmentId: "env-mini",
        source: "auto",
      }),
      selectMacTargetKey("env:env-studio"),
    ]);

    mocks.setGate = null;
    firstWriteGate.resolve();
    await concurrent;

    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
    const reloaded = await loadMacAgentRecord();
    expect(reloaded?.entries.map((entry) => entry.label)).toEqual([
      "MacBook Pro",
      "Mac Studio",
      "Mac mini",
    ]);
    expect(reloaded?.selectedKey).toBe("env:env-studio");

    // Concurrent forget + auto-sync for the same Studio token cannot resurrect Studio.
    await Promise.all([
      forgetMacAgentCredentials("env:env-studio"),
      syncMacAgentCredentials({
        baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
        token: studioToken,
        label: "Mac Studio",
        environmentId: "env-studio",
        source: "auto",
      }),
    ]);

    const afterForget = await loadMacAgentRecord();
    expect(afterForget?.entries.map((entry) => entry.label)).toEqual(["MacBook Pro", "Mac mini"]);
  });

  it("persists selection of a connected Darwin server even before an agent is saved", async () => {
    await selectMacTargetKey("env:env-studio");
    appAtomRegistry.set(macAgentCredentialsAtom, { status: "loading" });
    const reloaded = await loadMacAgentRecord();
    expect(reloaded).toEqual({
      entries: [],
      selectedKey: "env:env-studio",
      dismissedTokenHashes: [],
    });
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
    expect(record).toEqual({ entries: [], selectedKey: null, dismissedTokenHashes: [] });
    expect(mocks.keychain.has(STORAGE_KEY)).toBe(false);
  });
});
