import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { File, Paths } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import type { VoiceTranscriber } from "@t3tools/client-runtime/voice-input";

import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { checkGeminiKey, createGeminiTranscriber } from "./geminiTranscriber.halo";
import { checkOpenaiKey, createOpenaiTranscriber } from "./openaiTranscriber.halo";
import type { PhoneFetch, PhoneKeyCheck } from "./phoneTranscriber.halo";

const deviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const PhoneVoice = Schema.Struct({
  id: Schema.NonEmptyString,
  apiKey: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  /** Gemini's Smart cleanup; other providers leave it off. */
  smart: Schema.Boolean,
});
export type PhoneVoiceSettings = typeof PhoneVoice.Type;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(PhoneVoice)));

/** One provider the phone sends recordings to itself, with its own key on this phone. */
function createPhoneVoice(provider: {
  readonly id: "gemini" | "openai";
  readonly transcriber: (settings: PhoneVoiceSettings, canSend: () => boolean) => VoiceTranscriber;
  readonly checkKey: (
    apiKey: string,
    fetch: PhoneFetch,
    signal: AbortSignal,
  ) => Promise<PhoneKeyCheck>;
}) {
  const key = `halo.voice.${provider.id}.v1`;
  // The Keychain outlives an uninstall and the documents folder does not, so a reinstall starts clean.
  const markerFile = () => new File(Paths.document, `${provider.id}-voice-id`);
  // Switched off before the Keychain read settled; that read must not turn it back on.
  let offBeforeLoad = false;

  function persist(next: PhoneVoiceSettings | null) {
    if (next) markerFile().writeSync(next.id);
    SecureStore.setItem(key, JSON.stringify(next), deviceOnly);
  }

  async function read(): Promise<PhoneVoiceSettings | null> {
    await whenProtectedDataAvailable();
    let saved: PhoneVoiceSettings | null;
    try {
      const raw = await SecureStore.getItemAsync(key, deviceOnly);
      // A key saved or removed during that read replaces it; checking the old one would wipe it.
      if (appAtomRegistry.get(changed) !== undefined) {
        offBeforeLoad = false;
        return null;
      }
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

  const stored = Atom.make(Effect.promise(read)).pipe(Atom.keepAlive);
  const changed = Atom.make<PhoneVoiceSettings | null | undefined>(undefined).pipe(Atom.keepAlive);

  /** The key and choice saved on this phone; the key never leaves it except to its provider. */
  const atom = Atom.make((get) => {
    const current = get(changed);
    if (current !== undefined) return current;
    return AsyncResult.getOrElse(get(stored), () => null);
  });

  /** Turning something on saves first, so a failed save changes nothing. */
  function commit(next: PhoneVoiceSettings) {
    persist(next);
    appAtomRegistry.set(changed, next);
  }

  /** Turning something off applies first, so a failed save never leaves it armed. */
  function revoke(next: PhoneVoiceSettings | null) {
    appAtomRegistry.set(changed, next);
    persist(next);
  }

  return {
    atom,
    /** Saving a key never turns the provider on by itself; the caller enables it after consent. */
    saveKey(apiKey: string) {
      const current = appAtomRegistry.get(atom);
      commit({
        id: current?.id ?? uuidv4(),
        apiKey,
        enabled: current?.enabled ?? false,
        smart: current?.smart ?? false,
      });
    },
    removeKey() {
      revoke(null);
    },
    /** Call after clearing any environment grant, so only one destination is ever armed. */
    enable() {
      const current = appAtomRegistry.get(atom);
      if (current) commit({ ...current, enabled: true });
    },
    disable() {
      if (
        appAtomRegistry.get(changed) === undefined &&
        !AsyncResult.isSuccess(appAtomRegistry.get(stored))
      )
        offBeforeLoad = true;
      const current = appAtomRegistry.get(atom);
      if (current?.enabled) revoke({ ...current, enabled: false });
    },
    setSmart(smart: boolean) {
      const current = appAtomRegistry.get(atom);
      if (current) commit({ ...current, smart });
    },
    verifyKey: (apiKey: string, signal: AbortSignal) =>
      provider.checkKey(apiKey, expoFetch, signal),
    /** The route while this provider is the chosen destination. */
    routeAtom: Atom.make((get) => {
      const settings = get(atom);
      if (!settings?.enabled) return null;
      const registry = get.registry;
      return {
        onPhone: true,
        transcriber: provider.transcriber(settings, () => registry.get(atom) === settings),
      };
    }),
  };
}

export type PhoneVoiceProvider = ReturnType<typeof createPhoneVoice>;

export const geminiVoice = createPhoneVoice({
  id: "gemini",
  checkKey: checkGeminiKey,
  transcriber: (settings, canSend) =>
    createGeminiTranscriber({
      apiKey: settings.apiKey,
      smart: settings.smart,
      canSend,
      readAudio: (uri) => new File(uri).base64(),
      fetch: expoFetch,
    }),
});

export const openaiVoice = createPhoneVoice({
  id: "openai",
  checkKey: checkOpenaiKey,
  transcriber: (settings, canSend) =>
    createOpenaiTranscriber({
      apiKey: settings.apiKey,
      canSend,
      readAudio: (uri) => new File(uri),
      fetch: expoFetch,
    }),
});

/** Turns off every on-phone provider, even if saving one of them fails. */
export function disablePhoneVoice() {
  const failures: unknown[] = [];
  for (const voice of [geminiVoice, openaiVoice]) {
    try {
      voice.disable();
    } catch (cause) {
      failures.push(cause);
    }
  }
  if (failures.length) throw failures[0];
}

/** The on-phone route while one is the chosen destination, ahead of any environment grant. */
export const phoneVoiceRouteAtom = Atom.make(
  (get) => get(geminiVoice.routeAtom) ?? get(openaiVoice.routeAtom),
);
