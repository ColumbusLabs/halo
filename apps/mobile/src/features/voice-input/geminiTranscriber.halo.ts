import { msg } from "gt-react-native";
import * as Schema from "effect/Schema";

import { m } from "../../i18n/haloMessages.halo";
import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";

export const GEMINI_TRANSCRIBE_MODEL = "gemini-transcribe-1";
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
const REQUEST_TIMEOUT_MS = 90_000;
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

type GeminiRequest = {
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly redirect: "error";
  readonly signal: AbortSignal;
};
type GeminiResponse = { readonly ok: boolean; readonly status: number; text(): Promise<string> };
/** The slice of `fetch` this needs, so Expo's native fetch fits without a cast. */
export type GeminiFetch = (url: string, init: GeminiRequest) => Promise<GeminiResponse>;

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

function failure(message: string, status?: number) {
  return new VoiceTranscriptionError({
    code: "transcription-failed",
    message,
    // Google's bodies never echo the key, but the cause still carries only the status.
    ...(status === undefined ? {} : { cause: new Error(`Gemini responded with HTTP ${status}`) }),
  });
}

function mimeType(uri: string) {
  const extension = uri.split(/[?#]/, 1)[0]!.split(".").pop()?.toLowerCase() ?? "";
  return MIME_TYPES[extension];
}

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

/** Sends and reads the body under one deadline; the caller's signal still cancels without a deadline error. */
async function send(
  fetch: GeminiFetch,
  url: string,
  init: Omit<GeminiRequest, "redirect" | "signal">,
  signal: AbortSignal,
) {
  throwIfVoiceTranscriptionAborted(signal);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal: controller.signal });
    return { ok: response.ok, status: response.status, body: await response.text() };
  } catch (cause) {
    throwIfVoiceTranscriptionAborted(signal);
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: timedOut
        ? m(msg("Gemini took too long to respond. Try again."))
        : m(msg("Couldn’t reach Gemini. Check your connection and try again.")),
      cause,
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export function createGeminiTranscriber(input: {
  readonly apiKey: string;
  readonly smart: boolean;
  readonly canSend: () => boolean;
  readonly readAudio: (uri: string) => Promise<string>;
  readonly fetch: GeminiFetch;
}): VoiceTranscriber {
  function check(signal: AbortSignal) {
    throwIfVoiceTranscriptionAborted(signal);
    if (!input.canSend())
      throw new VoiceTranscriptionError({
        code: "cancelled",
        message: m(msg("Your transcription choice changed.")),
      });
  }
  return {
    async prepare({ signal }) {
      check(signal);
      return {
        locale: "auto",
        async transcribe(uri, { signal }) {
          check(signal);
          const mime = mimeType(uri);
          if (!mime) throw failure(m(msg("Gemini can’t read this recording format.")));
          const audio = await input.readAudio(uri);
          check(signal);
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
          check(signal);
          if (!ok) throw responseFailure(status, body);
          let json: unknown;
          try {
            json = JSON.parse(body);
          } catch {
            throw failure(m(msg("Gemini sent a response Halo couldn’t read.")));
          }
          return readGeminiTranscript(json);
        },
      };
    },
  };
}

export type GeminiKeyCheck = "valid" | "rejected" | "model-unavailable" | "unreachable";

/** A free metadata request that proves the key works and can see the transcription model. */
export async function checkGeminiKey(
  apiKey: string,
  fetch: GeminiFetch,
  signal: AbortSignal,
): Promise<GeminiKeyCheck> {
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
