import * as SecureStore from "expo-secure-store";
import { File, Paths } from "expo-file-system";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { fingerprintLinearToken } from "./haloLinearSyncLogic.halo";
import { clearLinearWorkspaceCache, linearClient, LinearFailure } from "./linearApi.halo";

const key = "halo.linear.personal.v1";
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const marker = () => new File(Paths.document, "halo-linear-install");

/**
 * In-memory fingerprint of the last confirmed Keychain Linear token:
 * - `undefined`: not yet read in this process
 * - `null`: confirmed absent
 * - `string`: FNV-1a fingerprint of the saved token
 */
let cachedTokenFingerprint: string | null | undefined;

export function peekCachedLinearTokenFingerprint(): string | null | undefined {
  return cachedTokenFingerprint;
}

export async function restoreLinearToken(): Promise<string | null> {
  await whenProtectedDataAvailable();
  const install = marker();
  if (!install.exists) {
    cachedTokenFingerprint = null;
    return null;
  }
  const saved = await SecureStore.getItemAsync(key, options);
  const id = install.textSync();
  if (!saved || !id || !saved.startsWith(id + "\n")) {
    cachedTokenFingerprint = null;
    return null;
  }
  const token = saved.slice(id.length + 1).trim();
  if (token.length === 0) {
    cachedTokenFingerprint = null;
    return null;
  }
  cachedTokenFingerprint = fingerprintLinearToken(token);
  return token;
}

export async function restoreLinear() {
  const token = await restoreLinearToken();
  return token ? linearClient(token) : null;
}

export async function connectLinear(token: string) {
  const client = linearClient(token);
  await client.verify();
  try {
    const id = uuidv4();
    marker().writeSync(id);
    await SecureStore.setItemAsync(key, id + "\n" + token, options);
    cachedTokenFingerprint = fingerprintLinearToken(token.trim());
  } catch {
    throw new LinearFailure("storage");
  }
  return client;
}

export async function disconnectLinear() {
  await SecureStore.deleteItemAsync(key, options);
  cachedTokenFingerprint = null;
  clearLinearWorkspaceCache();
}
