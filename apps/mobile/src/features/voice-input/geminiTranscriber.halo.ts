import { msg } from "gt-react-native";
import * as Schema from "effect/Schema";

import { m } from "../../i18n/haloMessages.halo";
import { throwIfVoiceTranscriptionAborted } from "@t3tools/client-runtime/voice-input";
import {
  createPhoneTranscriber,
  phoneTranscriptionFailure,
  recordingExtension,
  sendPhoneRequest,
  type PhoneFetch,
  type PhoneKeyCheck,
} from "./phoneTranscriber.halo";

export const GEMINI_TRANSCRIBE_MODEL = "gemini-transcribe-1";
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
// Inline audio shares a 20 MB request limit with the JSON around it.
const MAX_BASE64_LENGTH = 19_000_000;
const MIME_TYPES: Record<string, string> = {
  m4a: "audio/m4a",
  aac: "audio/aac",
  wav: "audio/wav",
  mp3: "audio/mp3",
  ogg: "audio/ogg",
  webm: "audio/webm",
};

const InteractionResponse = Schema.Struct({
  status: Schema.String,
  steps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        content: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              type: Schema.optionalKey(Schema.String),
              text: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
});
const decodeInteraction = Schema.decodeUnknownSync(InteractionResponse);

const failure = (message: string, status?: number) =>
  phoneTranscriptionFailure(message, "Gemini", status);

const send = (
  fetch: PhoneFetch,
  url: string,
  init: Parameters<typeof sendPhoneRequest>[2],
  signal: AbortSignal,
) =>
  sendPhoneRequest(fetch, url, init, signal, {
    slow: () => m(msg("Gemini took too long to respond. Try again.")),
    unreachable: () => m(msg("Couldn’t reach Gemini. Check your connection and try again.")),
  });

function isKeyRejection(status: number, body: string) {
  return status === 401 || status === 403 || (status === 400 && body.includes("API_KEY_INVALID"));
}

function responseFailure(status: number, body: string) {
  if (isKeyRejection(status, body))
    return failure(m(msg("Gemini rejected your API key. Replace it in Settings → Voice.")), status);
  if (status === 429)
    return failure(
      m(
        msg(
          "Gemini’s rate limit or quota was reached. Check your credits in Google AI Studio, then retry.",
        ),
      ),
      status,
    );
  if (status === 404)
    return failure(m(msg("Gemini Transcribe isn’t available for this API key.")), status);
  if (status >= 500) return failure(m(msg("Gemini is unavailable right now. Try again.")), status);
  return failure(m(msg("Gemini couldn’t transcribe this recording.")), status);
}

export function geminiTranscriptionRequest(audio: string, mime: string, smart: boolean) {
  return {
    model: GEMINI_TRANSCRIBE_MODEL,
    // Keep the recording and transcript out of Google's stored interactions.
    store: false,
    input: [{ type: "audio", data: audio, mime_type: mime }],
    generation_config: {
      transcription_config: { language_codes: [], mode: smart ? "smart" : "verbatim" },
    },
  };
}

export function readGeminiTranscript(json: unknown) {
  let interaction: typeof InteractionResponse.Type;
  try {
    interaction = decodeInteraction(json);
  } catch {
    throw failure(m(msg("Gemini sent a response Halo couldn’t read.")));
  }
  if (interaction.status !== "completed")
    throw failure(m(msg("Gemini couldn’t transcribe this recording.")));
  return (interaction.steps ?? [])
    .flatMap((step) => step.content ?? [])
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("\n");
}

export function createGeminiTranscriber(input: {
  readonly apiKey: string;
  readonly smart: boolean;
  readonly canSend: () => boolean;
  readonly readAudio: (uri: string) => Promise<string>;
  readonly fetch: PhoneFetch;
}) {
  return createPhoneTranscriber({
    canSend: input.canSend,
    async transcribe(uri, signal, check) {
      const mime = MIME_TYPES[recordingExtension(uri)];
      if (!mime) throw failure(m(msg("Gemini can’t read this recording format.")));
      const audio = await input.readAudio(uri);
      check();
      if (!audio.length)
        throw failure(m(msg("This recording couldn’t be read. Try recording again.")));
      if (audio.length > MAX_BASE64_LENGTH)
        throw failure(m(msg("This recording is too large to send to Gemini.")));
      const { ok, status, body } = await send(
        input.fetch,
        `${GEMINI_API}/interactions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": input.apiKey },
          body: JSON.stringify(geminiTranscriptionRequest(audio, mime, input.smart)),
        },
        signal,
      );
      check();
      if (!ok) throw responseFailure(status, body);
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        throw failure(m(msg("Gemini sent a response Halo couldn’t read.")));
      }
      return readGeminiTranscript(json);
    },
  });
}

/** A free metadata request that proves the key works and can see the transcription model. */
export async function checkGeminiKey(
  apiKey: string,
  fetch: PhoneFetch,
  signal: AbortSignal,
): Promise<PhoneKeyCheck> {
  let response: Awaited<ReturnType<typeof send>>;
  try {
    response = await send(
      fetch,
      `${GEMINI_API}/models/${GEMINI_TRANSCRIBE_MODEL}`,
      { method: "GET", headers: { "x-goog-api-key": apiKey } },
      signal,
    );
  } catch {
    throwIfVoiceTranscriptionAborted(signal);
    return "unreachable";
  }
  if (response.ok) return "valid";
  if (isKeyRejection(response.status, response.body)) return "rejected";
  if (response.status === 404) return "model-unavailable";
  return "unreachable";
}
