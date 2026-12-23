import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { File, Paths } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";

import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { checkGeminiKey, createGeminiTranscriber } from "./geminiTranscriber.halo";

const key = "halo.voice.gemini.v1";
const deviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// The Keychain outlives an uninstall and the documents folder does not, so a reinstall starts clean.
const markerFile = () => new File(Paths.document, "gemini-voice-id");
const GeminiVoice = Schema.Struct({
  id: Schema.NonEmptyString,
  apiKey: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  smart: Schema.Boolean,
});
export type GeminiVoice = typeof GeminiVoice.Type;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(GeminiVoice)));

// Gemini was switched off before the Keychain read settled; that read must not turn it back on.
let offBeforeLoad = false;

function persist(next: GeminiVoice | null) {
  if (next) markerFile().writeSync(next.id);
  SecureStore.setItem(key, JSON.stringify(next), deviceOnly);
}

async function readGeminiVoice(): Promise<GeminiVoice | null> {
  await whenProtectedDataAvailable();
  let saved: GeminiVoice | null;
  try {
    const raw = await SecureStore.getItemAsync(key, deviceOnly);
    saved = raw ? decode(raw) : null;
    const marker = markerFile();
    if (saved && (!marker.exists || marker.textSync() !== saved.id)) {
      saved = null;
      persist(null);
    }
  } catch {
    saved = null;
  }
  if (saved?.enabled && offBeforeLoad) {
    saved = { ...saved, enabled: false };
    try {
      persist(saved);
    } catch {
      // This session stays off; the next launch reads the old choice again.
    }
  }
  offBeforeLoad = false;
  return saved;
}

const stored = Atom.make(Effect.promise(readGeminiVoice)).pipe(Atom.keepAlive);
const changed = Atom.make<GeminiVoice | null | undefined>(undefined).pipe(Atom.keepAlive);

/** The key and choice saved on this phone; the key never leaves it except to Google. */
export const geminiVoiceAtom = Atom.make((get) => {
  const current = get(changed);
  if (current !== undefined) return current;
  return AsyncResult.getOrElse(get(stored), () => null);
});

/** Turning something on saves first, so a failed save changes nothing. */
function commit(next: GeminiVoice) {
  persist(next);
  appAtomRegistry.set(changed, next);
}

/** Turning something off applies first, so a failed save never leaves Gemini armed. */
function revoke(next: GeminiVoice | null) {
  appAtomRegistry.set(changed, next);
  persist(next);
}

/** Saving a key never turns Gemini on by itself; the caller enables it after consent. */
export function saveGeminiKey(apiKey: string) {
  const current = appAtomRegistry.get(geminiVoiceAtom);
  commit({
    id: current?.id ?? uuidv4(),
    apiKey,
    enabled: current?.enabled ?? false,
    smart: current?.smart ?? false,
  });
}

export function removeGeminiKey() {
  revoke(null);
}

/** Call after clearing any environment grant, so only one destination is ever armed. */
export function enableGeminiVoice() {
  const current = appAtomRegistry.get(geminiVoiceAtom);
  if (current) commit({ ...current, enabled: true });
}

export function disableGeminiVoice() {
  if (
    appAtomRegistry.get(changed) === undefined &&
    !AsyncResult.isSuccess(appAtomRegistry.get(stored))
  )
    offBeforeLoad = true;
  const current = appAtomRegistry.get(geminiVoiceAtom);
  if (current?.enabled) revoke({ ...current, enabled: false });
}

export function setGeminiSmart(smart: boolean) {
  const current = appAtomRegistry.get(geminiVoiceAtom);
  if (current) commit({ ...current, smart });
}

export const verifyGeminiKey = (apiKey: string, signal: AbortSignal) =>
  checkGeminiKey(apiKey, expoFetch, signal);

/** Gemini's route while it is the chosen destination, ahead of any environment grant. */
export const geminiVoiceRouteAtom = Atom.make((get) => {
  const settings = get(geminiVoiceAtom);
  if (!settings?.enabled) return null;
  const registry = get.registry;
  return {
    transcriber: createGeminiTranscriber({
      apiKey: settings.apiKey,
      smart: settings.smart,
      canSend: () => registry.get(geminiVoiceAtom) === settings,
      readAudio: (uri) => new File(uri).base64(),
      fetch: expoFetch,
    }),
  };
});
