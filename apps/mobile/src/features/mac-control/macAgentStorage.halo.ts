import * as Atom from "effect/reactivity/Atom";
import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";

import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";

const STORAGE_KEY = "halo.macAgent.v1";
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
// The Keychain outlives an uninstall and the documents folder does not, so a reinstall starts clean.
const markerFile = () => new File(Paths.document, "halo-mac-agent-install");
const MAX_DISMISSED_TOKENS = 10;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export type MacAgentPairingSource = "auto" | "manual";

export interface SavedMacAgentCredentials {
  readonly baseUrl: string;
  readonly token: string;
  readonly label?: string;
  readonly environmentId?: string;
  readonly source?: MacAgentPairingSource;
}

export interface StoredMacAgentRecord {
  readonly credentials: SavedMacAgentCredentials | null;
  readonly dismissedTokenHashes: readonly string[];
}

interface PersistedMacAgentPayload extends StoredMacAgentRecord {
  readonly installId: string;
}

export type MacAgentCredentialsState =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly credentials: SavedMacAgentCredentials | null;
      readonly dismissedTokenHashes: readonly string[];
    };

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

function normalizeCredentials(value: unknown): SavedMacAgentCredentials | null {
  if (typeof value !== "object" || value === null) return null;
  const parsed = value as Record<string, unknown>;
  if (
    typeof parsed.baseUrl !== "string" ||
    parsed.baseUrl.trim().length === 0 ||
    typeof parsed.token !== "string" ||
    parsed.token.trim().length < 16
  ) {
    return null;
  }
  const label =
    typeof parsed.label === "string" && parsed.label.trim().length > 0
      ? parsed.label.trim()
      : undefined;
  const environmentId =
    typeof parsed.environmentId === "string" && parsed.environmentId.trim().length > 0
      ? parsed.environmentId.trim()
      : undefined;
  const source: MacAgentPairingSource | undefined =
    parsed.source === "manual" || parsed.source === "auto" ? parsed.source : undefined;
  return {
    baseUrl: parsed.baseUrl.trim().replace(/\/+$/u, ""),
    token: parsed.token.trim(),
    ...(label ? { label } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(source ? { source } : {}),
  };
}

function parsePersistedPayload(raw: string | null): PersistedMacAgentPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return null;
    const installId = typeof parsed.installId === "string" ? parsed.installId.trim() : "";
    if (!installId) return null;
    const credentials = normalizeCredentials(parsed.credentials);
    const dismissedTokenHashes = Array.isArray(parsed.dismissedTokenHashes)
      ? parsed.dismissedTokenHashes
          .filter(
            (entry): entry is string =>
              typeof entry === "string" && SHA256_HEX_PATTERN.test(entry.trim()),
          )
          .map((entry) => entry.trim().toLowerCase())
          .slice(-MAX_DISMISSED_TOKENS)
      : [];
    return { installId, credentials, dismissedTokenHashes };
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

export function loadMacAgentRecord(): Promise<StoredMacAgentRecord | null> {
  const current = appAtomRegistry.get(macAgentCredentialsAtom);
  if (current.status === "ready") {
    return Promise.resolve({
      credentials: current.credentials,
      dismissedTokenHashes: current.dismissedTokenHashes,
    });
  }
  if (!loadPromise) {
    loadPromise = whenProtectedDataAvailable()
      .then(() => SecureStore.getItemAsync(STORAGE_KEY, STORE_OPTIONS))
      .then(async (raw) => {
        const payload = parsePersistedPayload(raw);
        const installId = readInstallId();
        let record: StoredMacAgentRecord;
        if (payload && installId && payload.installId === installId) {
          record = {
            credentials: payload.credentials,
            dismissedTokenHashes: payload.dismissedTokenHashes,
          };
        } else {
          if (raw) {
            await SecureStore.deleteItemAsync(STORAGE_KEY, STORE_OPTIONS).catch(() => {});
          }
          record = { credentials: null, dismissedTokenHashes: [] };
        }
        appAtomRegistry.set(macAgentCredentialsAtom, {
          status: "ready",
          credentials: record.credentials,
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

export async function saveMacAgentCredentials(
  credentials: SavedMacAgentCredentials,
): Promise<SavedMacAgentCredentials> {
  const normalized = normalizeCredentials(credentials);
  if (!normalized) {
    throw new Error("Invalid Mac agent credentials.");
  }
  const tokenHash = await hashMacAgentToken(normalized.token);
  const current = appAtomRegistry.get(macAgentCredentialsAtom);
  const dismissedTokenHashes =
    current.status === "ready"
      ? current.dismissedTokenHashes.filter((hash) => hash !== tokenHash)
      : [];
  const installId = ensureInstallId();
  const nextPayload: PersistedMacAgentPayload = {
    installId,
    credentials: normalized,
    dismissedTokenHashes,
  };
  await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(nextPayload), STORE_OPTIONS);
  appAtomRegistry.set(macAgentCredentialsAtom, {
    status: "ready",
    credentials: normalized,
    dismissedTokenHashes,
  });
  return normalized;
}

export async function forgetMacAgentCredentials(): Promise<void> {
  const current = appAtomRegistry.get(macAgentCredentialsAtom);
  const forgottenToken = current.status === "ready" ? current.credentials?.token : undefined;
  const previousDismissed = current.status === "ready" ? current.dismissedTokenHashes : [];
  const forgottenHash = forgottenToken ? await hashMacAgentToken(forgottenToken) : undefined;
  const dismissedTokenHashes = forgottenHash
    ? [...new Set([...previousDismissed, forgottenHash])].slice(-MAX_DISMISSED_TOKENS)
    : previousDismissed;

  if (dismissedTokenHashes.length > 0) {
    const installId = ensureInstallId();
    const nextPayload: PersistedMacAgentPayload = {
      installId,
      credentials: null,
      dismissedTokenHashes,
    };
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(nextPayload), STORE_OPTIONS);
  } else {
    await SecureStore.deleteItemAsync(STORAGE_KEY, STORE_OPTIONS);
  }
  appAtomRegistry.set(macAgentCredentialsAtom, {
    status: "ready",
    credentials: null,
    dismissedTokenHashes,
  });
}
