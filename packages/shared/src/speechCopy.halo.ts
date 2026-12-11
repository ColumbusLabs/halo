import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** Gemini is sent the recording alone: no vocabulary hints or project names. */
export function geminiSpeechDisclosure(environment: string, resolve: M) {
  return resolve(msg`After you stop, ${{ environment }} sends the recording to Google.`);
}
