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

export const OPENAI_TRANSCRIBE_MODEL = "gpt-transcribe";
const OPENAI_API = "https://api.openai.com/v1";
const MAX_FILE_BYTES = 25_000_000;
const FORMATS = new Set(["flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "wav", "webm"]);
const decodeTranscription = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ text: Schema.String })),
);

const failure = (message: string, status?: number) =>
  phoneTranscriptionFailure(message, "OpenAI", status);

const send = (
  fetch: PhoneFetch,
  url: string,
  init: Parameters<typeof sendPhoneRequest>[2],
  signal: AbortSignal,
) =>
  sendPhoneRequest(fetch, url, init, signal, {
    slow: () => m(msg("OpenAI took too long to respond. Try again.")),
    unreachable: () => m(msg("Couldn’t reach OpenAI. Check your connection and try again.")),
  });

const authorization = (apiKey: string) => ({ authorization: `Bearer ${apiKey}` });

function responseFailure(status: number) {
  if (status === 401 || status === 403)
    return failure(m(msg("OpenAI rejected your API key. Replace it in Settings → Voice.")), status);
  if (status === 429)
    return failure(
      m(
        msg(
          "OpenAI’s rate limit or quota was reached. Check your billing on OpenAI Platform, then retry.",
        ),
      ),
      status,
    );
  if (status === 404)
    return failure(m(msg("GPT Transcribe isn’t available for this API key.")), status);
  if (status >= 500) return failure(m(msg("OpenAI is unavailable right now. Try again.")), status);
  return failure(m(msg("OpenAI couldn’t transcribe this recording.")), status);
}

/** The slice of Expo's `File` this reads. */
type PhoneRecording = {
  readonly size: number;
  readonly type: string;
  bytes(): Promise<Uint8Array>;
};

/** Reads the whole file before the request, so a disk failure is never blamed on the connection. */
async function readRecording(readAudio: (uri: string) => PhoneRecording, uri: string) {
  const unreadable = () => failure(m(msg("This recording couldn’t be read. Try recording again.")));
  let recording: PhoneRecording;
  try {
    recording = readAudio(uri);
    if (!recording.size) throw unreadable();
  } catch {
    throw unreadable();
  }
  if (recording.size > MAX_FILE_BYTES)
    throw failure(m(msg("This recording is too large to send to OpenAI.")));
  try {
    return { type: recording.type, bytes: await recording.bytes() };
  } catch {
    throw unreadable();
  }
}

export function createOpenaiTranscriber(input: {
  readonly apiKey: string;
  readonly canSend: () => boolean;
  readonly readAudio: (uri: string) => PhoneRecording;
  readonly fetch: PhoneFetch;
}) {
  return createPhoneTranscriber({
    canSend: input.canSend,
    async transcribe(uri, signal, check) {
      const extension = recordingExtension(uri);
      if (!FORMATS.has(extension))
        throw failure(m(msg("OpenAI can’t read this recording format.")));
      const audio = await readRecording(input.readAudio, uri);
      check();
      const form = new FormData();
      form.append("model", OPENAI_TRANSCRIBE_MODEL);
      // OpenAI reads the format from the filename. Expo's fetch takes it from the part itself,
      // and React Native can't build a Blob from bytes, so this is a plain object.
      form.append("file", {
        name: `recording.${extension}`,
        type: audio.type,
        bytes: async () => audio.bytes,
      } as unknown as Blob);
      const { ok, status, body } = await send(
        input.fetch,
        `${OPENAI_API}/audio/transcriptions`,
        { method: "POST", headers: authorization(input.apiKey), body: form },
        signal,
      );
      check();
      if (!ok) throw responseFailure(status);
      try {
        return decodeTranscription(body).text;
      } catch {
        throw failure(m(msg("OpenAI sent a response Halo couldn’t read.")));
      }
    },
  });
}

/**
 * A free metadata request that proves the key works. A restricted key may be allowed to
 * transcribe but not to read models, so that refusal counts as valid.
 */
export async function checkOpenaiKey(
  apiKey: string,
  fetch: PhoneFetch,
  signal: AbortSignal,
): Promise<PhoneKeyCheck> {
  let response: Awaited<ReturnType<typeof send>>;
  try {
    response = await send(
      fetch,
      `${OPENAI_API}/models/${OPENAI_TRANSCRIBE_MODEL}`,
      { method: "GET", headers: authorization(apiKey) },
      signal,
    );
  } catch {
    throwIfVoiceTranscriptionAborted(signal);
    return "unreachable";
  }
  if (response.ok) return "valid";
  if (response.status === 401 || response.status === 403)
    return /missing scopes:[^"]*\bmodel\.read\b/i.test(response.body) ? "valid" : "rejected";
  if (response.status === 404) return "model-unavailable";
  return "unreachable";
}
