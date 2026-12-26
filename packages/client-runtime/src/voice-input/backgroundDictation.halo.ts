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
      async prepare(initial) {
        const source = current();
        if (!source) throw unavailable();
        const prepared = await source.prepare(initial);
        let active = prepared;
        return {
          get locale() {
            return active.locale;
          },
          // Both environment adapters start their probe in prepare and await it
          // in transcribe. Exposing it as live speech would discard audio on a
          // failed probe and block Stop on a connection we no longer use.
          async transcribe(uri, options) {
            throwIfVoiceTranscriptionAborted(options.signal);
            const route = current();
            if (!route) throw unavailable();
            active =
              route === source && initial.signal === options.signal
                ? prepared
                : await route.prepare(options);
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
