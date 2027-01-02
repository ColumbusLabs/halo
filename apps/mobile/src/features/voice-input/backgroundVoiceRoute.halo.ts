import { makeBackgroundVoiceRouteAtom } from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";

import { voiceGrantAtom, voiceRouteAtom } from "./voiceDestination";

const environmentGrantAtom = Atom.make((get) => {
  const route = get(voiceRouteAtom);
  return route && "onPhone" in route ? null : get(voiceGrantAtom);
});
const environmentRouteAtom = makeBackgroundVoiceRouteAtom(environmentGrantAtom, voiceRouteAtom);

/** The route a recording keeps while the phone is away: it follows the grant, not the connection. */
export const backgroundVoiceRouteAtom = Atom.make(
  (get) => get(environmentRouteAtom) ?? get(voiceRouteAtom),
);
