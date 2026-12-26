import {
  dedupeMacAgentEntries,
  findMacAgentEntryToForget,
  isMacTargetKey,
  macCredentialKey,
  MAX_DISMISSED_MAC_AGENT_TOKENS,
  normalizeSavedMacAgentCredentials,
  removeMacAgentEntry,
  selectMacTargetInRecord,
  syncAutoMacAgentEntry,
  upsertManualMacAgentEntry,
  type MacAgentCredentialsState,
  type MacAgentPairingSource,
  type MacTargetKey,
  type SavedMacAgentCredentials,
  type StoredMacAgentRecord,
} from "@t3tools/client-runtime/halo-mac-control";
import * as Atom from "effect/reactivity/Atom";
import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";

import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";

export type {
  MacAgentCredentialsState,
  MacAgentPairingSource,
  MacTargetKey,
  SavedMacAgentCredentials,
  StoredMacAgentRecord,
};

const STORAGE_KEY = "halo.macAgent.v1";
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
// The Keychain outlives an uninstall and the documents folder does not, so a reinstall starts clean.
const markerFile = () => new File(Paths.document, "halo-mac-agent-install");
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

interface PersistedMacAgentPayloadV2 extends StoredMacAgentRecord {
  readonly version: 2;
  readonly installId: string;
}

export const macAgentCredentialsAtom = Atom.make<MacAgentCredentialsState>({
  status: "loading",
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:halo-mac-agent-credentials"));

export async function hashMacAgentToken(token: string): Promise<string> {
  return (
    await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, token.trim())
  ).toLowerCase();
}

export async function isMacAgentTokenDismissed(
  record: Pick<StoredMacAgentRecord, "dismissedTokenHashes">,
  token: string,
): Promise<boolean> {
  if (record.dismissedTokenHashes.length === 0) return false;
  const hash = await hashMacAgentToken(token);
  return record.dismissedTokenHashes.includes(hash);
}

function parseDismissedTokenHashes(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is string =>
        typeof entry === "string" && SHA256_HEX_PATTERN.test(entry.trim()),
    )
    .map((entry) => entry.trim().toLowerCase())
    .slice(-MAX_DISMISSED_MAC_AGENT_TOKENS);
}

function parsePersistedPayload(
  raw: string | null,
): { readonly payload: PersistedMacAgentPayloadV2; readonly migrated: boolean } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return null;
    const installId = typeof parsed.installId === "string" ? parsed.installId.trim() : "";
    if (!installId) return null;
    const dismissedTokenHashes = parseDismissedTokenHashes(parsed.dismissedTokenHashes);

    if (Array.isArray(parsed.entries)) {
      const entries = dedupeMacAgentEntries(parsed.entries as SavedMacAgentCredentials[]);
      const selectedKey = isMacTargetKey(parsed.selectedKey) ? parsed.selectedKey : null;
      return {
        payload: {
          version: 2,
          installId,
          entries,
          selectedKey,
          dismissedTokenHashes,
        },
        migrated: parsed.version !== 2,
      };
    }

    if ("credentials" in parsed) {
      const legacy = normalizeSavedMacAgentCredentials(parsed.credentials);
      const entries = legacy ? [legacy] : [];
      const selectedKey = legacy ? macCredentialKey(legacy) : null;
      return {
        payload: {
          version: 2,
          installId,
          entries,
          selectedKey,
          dismissedTokenHashes,
        },
        migrated: true,
      };
    }

    return null;
  } catch {
    return null;
  }
}

function ensureInstallId(): string {
  const marker = markerFile();
  if (marker.exists) {
    const existing = marker.textSync().trim();
    if (existing) return existing;
  }
  const next = uuidv4();
  marker.writeSync(next);
  return next;
}

function readInstallId(): string | null {
  const marker = markerFile();
  if (!marker.exists) return null;
  const existing = marker.textSync().trim();
  return existing || null;
}

let loadPromise: Promise<StoredMacAgentRecord | null> | null = null;
let mutationQueue: Promise<void> = Promise.resolve();

function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(task, task);
  mutationQueue = run.then(
    () => {},
    () => {},
  );
  return run;
}

async function persistRecord(record: StoredMacAgentRecord): Promise<void> {
  if (
    record.entries.length === 0 &&
    record.dismissedTokenHashes.length === 0 &&
    record.selectedKey === null
  ) {
    await SecureStore.deleteItemAsync(STORAGE_KEY, STORE_OPTIONS);
  } else {
    const installId = ensureInstallId();
    const nextPayload: PersistedMacAgentPayloadV2 = {
      version: 2,
      installId,
      entries: record.entries,
      selectedKey: record.selectedKey,
      dismissedTokenHashes: record.dismissedTokenHashes,
    };
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(nextPayload), STORE_OPTIONS);
  }
  appAtomRegistry.set(macAgentCredentialsAtom, {
    status: "ready",
    entries: record.entries,
    selectedKey: record.selectedKey,
    dismissedTokenHashes: record.dismissedTokenHashes,
  });
}

export function loadMacAgentRecord(): Promise<StoredMacAgentRecord | null> {
  const current = appAtomRegistry.get(macAgentCredentialsAtom);
  if (current.status === "ready") {
    return Promise.resolve({
      entries: current.entries,
      selectedKey: current.selectedKey,
      dismissedTokenHashes: current.dismissedTokenHashes,
    });
  }
  if (!loadPromise) {
    loadPromise = whenProtectedDataAvailable()
      .then(() => SecureStore.getItemAsync(STORAGE_KEY, STORE_OPTIONS))
      .then(async (raw) => {
        const parsed = parsePersistedPayload(raw);
        const installId = readInstallId();
        let record: StoredMacAgentRecord;
        if (parsed && installId && parsed.payload.installId === installId) {
          record = {
            entries: parsed.payload.entries,
            selectedKey: parsed.payload.selectedKey,
            dismissedTokenHashes: parsed.payload.dismissedTokenHashes,
          };
          if (parsed.migrated) {
            await SecureStore.setItemAsync(
              STORAGE_KEY,
              JSON.stringify(parsed.payload),
              STORE_OPTIONS,
            ).catch(() => {});
          }
        } else {
          if (raw) {
            await SecureStore.deleteItemAsync(STORAGE_KEY, STORE_OPTIONS).catch(() => {});
          }
          record = { entries: [], selectedKey: null, dismissedTokenHashes: [] };
        }
        appAtomRegistry.set(macAgentCredentialsAtom, {
          status: "ready",
          entries: record.entries,
          selectedKey: record.selectedKey,
          dismissedTokenHashes: record.dismissedTokenHashes,
        });
        return record;
      })
      .catch(() => {
        // Leave state as loading on transient Keychain errors (e.g. device locked) so later
        // reads retry instead of permanently caching "not paired".
        return null;
      })
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

export function saveMacAgentCredentials(
  credentials: SavedMacAgentCredentials,
  options?: { readonly select?: boolean; readonly replaceKey?: MacTargetKey },
): Promise<SavedMacAgentCredentials> {
  return enqueueMutation(async () => {
    const normalized = normalizeSavedMacAgentCredentials(credentials);
    if (!normalized) {
      throw new Error("Invalid Mac agent credentials.");
    }
    const base = await loadMacAgentRecord();
    if (!base) {
      throw new Error("Mac agent storage is unavailable.");
    }
    const tokenHash = await hashMacAgentToken(normalized.token);
    const select = options?.select ?? normalized.source !== "auto";
    const result = upsertManualMacAgentEntry(base, normalized, tokenHash, { ...options, select });
    if (result.changed) {
      await persistRecord(result.record);
    }
    return result.entry;
  });
}

export function syncMacAgentCredentials(credentials: SavedMacAgentCredentials): Promise<boolean> {
  return enqueueMutation(async () => {
    const normalized = normalizeSavedMacAgentCredentials({ ...credentials, source: "auto" });
    if (!normalized || !normalized.environmentId) {
      return false;
    }
    const base = await loadMacAgentRecord();
    if (!base) {
      return false;
    }
    const tokenHash = await hashMacAgentToken(normalized.token);
    const result = syncAutoMacAgentEntry(base, normalized, tokenHash);
    if (!result.changed) {
      return false;
    }
    await persistRecord(result.record);
    return true;
  });
}

export function selectMacTargetKey(selectedKey: MacTargetKey | null): Promise<void> {
  return enqueueMutation(async () => {
    const base = await loadMacAgentRecord();
    if (!base) throw new Error("Mac agent storage is unavailable.");
    const result = selectMacTargetInRecord(base, selectedKey);
    if (!result.changed) return;
    await persistRecord(result.record);
  });
}

export function forgetMacAgentCredentials(
  targetKey?: MacTargetKey,
  options?: { readonly keepSelectedKey?: boolean },
): Promise<void> {
  return enqueueMutation(async () => {
    const base = await loadMacAgentRecord();
    if (!base) {
      throw new Error("Mac agent storage is unavailable.");
    }
    const target = findMacAgentEntryToForget(base, targetKey);
    if (!target) {
      return;
    }
    const resolvedKey = macCredentialKey(target);
    const forgottenHash = await hashMacAgentToken(target.token);
    const result = removeMacAgentEntry(base, resolvedKey, forgottenHash, {
      keepSelectedKey: options?.keepSelectedKey,
    });
    if (!result.changed) return;
    await persistRecord(result.record);
  });
}
