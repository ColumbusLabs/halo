import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { translatableMessage } from "../errors/translatable.ts";
import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
  type VoiceTranscriber,
} from "./transcription.ts";

type Route = { readonly transcriber: VoiceTranscriber | null } | null;

// A recording belongs to the grant. The live route (including scope and capability
// checks) can disappear or acquire a new connection while the phone is away.
export function makeBackgroundVoiceRouteAtom(
  grantAtom: Atom.Atom<{ readonly id: string } | null>,
  routeAtom: Atom.Atom<Route>,
) {
  return Atom.make((get): Route => {
    const grant = get(grantAtom);
    if (!grant) return null;
    get.mount(routeAtom);
    const registry = get.registry;
    const current = () =>
      registry.get(grantAtom) === grant ? registry.get(routeAtom)?.transcriber : null;

    const transcriber: VoiceTranscriber = {
      async prepare(options) {
        const source = current();
        if (!source) throw unavailable();
        const prepared = await source.prepare(options);
        let active = prepared;
        return {
          get locale() {
            return active.locale;
          },
          async start(uri, options) {
            try {
              return (await prepared.start?.(uri, options)) ?? null;
            } catch (error) {
              // A stale model/key probe must not discard an in-progress file recording.
              if (options.signal.aborted || current() === source) throw error;
              return null;
            }
          },
          async transcribe(uri, options) {
            throwIfVoiceTranscriptionAborted(options.signal);
            const route = current();
            if (!route) throw unavailable();
            active = route === source ? prepared : await route.prepare(options);
            return active.transcribe(uri, options);
          },
        };
      },
    };
    return { transcriber };
  });
}

function unavailable() {
  return new VoiceTranscriptionError({
    code: "unavailable",
    ...translatableMessage(msg("Voice transcription is not available.")),
  });
}
