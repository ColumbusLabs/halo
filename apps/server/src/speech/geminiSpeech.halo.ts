import { CloudSpeechError } from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

// Gemini transcription through the Interactions API, as the mobile app's direct transcriber does.
const GEMINI_TRANSCRIBE_MODEL = "gemini-transcribe-1";
export const GEMINI_TRANSCRIBE_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
export const GEMINI_MODEL_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TRANSCRIBE_MODEL}`;

// Inline audio shares Google's 20 MB request limit with the JSON around it, so the base64 stays
// under 19 MB, as on the phone. 16 kHz mono 16-bit WAV reaches that after about seven minutes.
export const MAX_GEMINI_WAV_BYTES = Math.floor(19_000_000 / 4) * 3;

export const geminiAudioTooLarge = (audio: Uint8Array) => audio.byteLength > MAX_GEMINI_WAV_BYTES;

export const authorizeGemini = (key: string) => HttpClientRequest.setHeader("x-goog-api-key", key);

// Gemini documents its language hints as regional BCP-47 codes, not the bare tags the dictation
// setting holds (https://ai.google.dev/gemini-api/docs/transcribe#supported-languages). A
// language it lists no code for is left to its own detection.
const GEMINI_LANGUAGE_CODES: Readonly<Record<string, ReadonlyArray<string>>> = {
  ar: ["ar-EG"],
  bg: ["bg-BG"],
  ca: ["ca-ES"],
  cs: ["cs-CZ"],
  da: ["da-DK"],
  de: ["de-DE"],
  el: ["el-GR"],
  en: ["en-US", "en-GB", "en-IN"],
  es: ["es-419", "es-US"],
  fa: ["fa-IR"],
  fi: ["fi-FI"],
  fr: ["fr-FR"],
  hi: ["hi-IN"],
  hr: ["hr-HR"],
  hu: ["hu-HU"],
  id: ["id-ID"],
  it: ["it-IT"],
  ja: ["ja-JP"],
  ko: ["ko-KR"],
  mk: ["mk-MK"],
  ms: ["ms-MY"],
  nl: ["nl-NL"],
  pl: ["pl-PL"],
  pt: ["pt-BR", "pt-PT"],
  ro: ["ro-RO"],
  ru: ["ru-RU"],
  sk: ["sk-SK"],
  sv: ["sv-SE"],
  th: ["th-TH"],
  tr: ["tr-TR"],
  uk: ["uk-UA"],
  vi: ["vi-VN"],
  zh: ["cmn-Hans-CN"],
};

export function geminiAudioBody(
  audio: Uint8Array,
  language = "auto",
  smart = false,
  // An original phone recording arrives as M4A, which Gemini reads as the phone sends it.
  mimeType: "audio/wav" | "audio/m4a" = "audio/wav",
) {
  return HttpClientRequest.bodyJsonUnsafe({
    model: GEMINI_TRANSCRIBE_MODEL,
    // Keep the recording and transcript out of Google's stored interactions.
    store: false,
    input: [
      {
        type: "audio",
        data: Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64"),
        mime_type: mimeType,
      },
    ],
    generation_config: {
      transcription_config: {
        language_codes: GEMINI_LANGUAGE_CODES[language] ?? [],
        mode: smart ? "smart" : "verbatim",
      },
    },
  });
}

const Interaction = Schema.Struct({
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

function failureReason(status: number, body: string): CloudSpeechError["reason"] {
  // Google answers a malformed or revoked key with 400 rather than 401.
  if (status === 401 || status === 403 || (status === 400 && body.includes("API_KEY_INVALID")))
    return "rejected-key";
  if (status === 429) return "rate-limit";
  if (status === 404) return "model-unavailable";
  return "unavailable";
}

/** A free metadata request that proves the key works and can see the transcription model. */
export const verifyGeminiKey = Effect.fn("CloudSpeech.verifyGeminiKey")(function* <E, R>(
  key: string,
  execute: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>,
) {
  const unavailable = (cause?: unknown) =>
    new CloudSpeechError({ provider: "gemini", reason: "unavailable", cause });
  const response = yield* execute(
    HttpClientRequest.get(GEMINI_MODEL_URL).pipe(authorizeGemini(key)),
  ).pipe(
    Effect.mapError(unavailable),
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(unavailable()),
    }),
  );
  if (response.status >= 200 && response.status < 300) return;
  const body =
    response.status === 400 ? yield* response.text.pipe(Effect.orElseSucceed(() => "")) : "";
  return yield* new CloudSpeechError({
    provider: "gemini",
    reason: failureReason(response.status, body),
  });
});

export const readGeminiTranscription = Effect.fn("CloudSpeech.readGeminiTranscription")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const failure = (reason: CloudSpeechError["reason"]) =>
    new CloudSpeechError({ provider: "gemini", reason });
  if (response.status < 200 || response.status >= 300) {
    // Only a 400 needs its body, to tell a bad key from a bad request.
    const body =
      response.status === 400 ? yield* response.text.pipe(Effect.orElseSucceed(() => "")) : "";
    return yield* failure(failureReason(response.status, body));
  }
  const interaction = yield* HttpClientResponse.schemaBodyJson(Interaction)(response).pipe(
    Effect.mapError(() => failure("unavailable")),
  );
  if (interaction.status !== "completed") return yield* failure("unavailable");
  const text = (interaction.steps ?? [])
    .flatMap((step) => step.content ?? [])
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("\n");
  return { text };
});
