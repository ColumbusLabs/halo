import * as SecureStore from "expo-secure-store";
import { File, Paths } from "expo-file-system";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { linearClient, LinearFailure } from "./linearApi.halo";

const key = "halo.linear.personal.v1";
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const marker = () => new File(Paths.document, "halo-linear-install");

export async function restoreLinearToken(): Promise<string | null> {
  await whenProtectedDataAvailable();
  const install = marker();
  if (!install.exists) return null;
  const saved = await SecureStore.getItemAsync(key, options);
  const id = install.textSync();
  if (!saved || !id || !saved.startsWith(id + "\n")) return null;
  const token = saved.slice(id.length + 1).trim();
  return token.length > 0 ? token : null;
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
  } catch {
    throw new LinearFailure("storage");
  }
  return client;
}

export async function disconnectLinear() {
  await SecureStore.deleteItemAsync(key, options);
}
