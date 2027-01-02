import { msg } from "gt-react-native";

import { m } from "../../i18n/haloMessages.halo";
import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";

const REQUEST_TIMEOUT_MS = 90_000;

type PhoneRequest = {
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string | FormData;
  readonly redirect: "error";
  readonly signal: AbortSignal;
};
type PhoneResponse = { readonly ok: boolean; readonly status: number; text(): Promise<string> };
/** The slice of `fetch` this needs, so Expo's native fetch fits without a cast. */
export type PhoneFetch = (url: string, init: PhoneRequest) => Promise<PhoneResponse>;

export type PhoneKeyCheck = "valid" | "rejected" | "model-unavailable" | "unreachable";

/** A failed request to a provider the phone calls itself. The cause carries only the status. */
export function phoneTranscriptionFailure(message: string, provider: string, status?: number) {
  return new VoiceTranscriptionError({
    code: "transcription-failed",
    message,
    ...(status === undefined
      ? {}
      : { cause: new Error(`${provider} responded with HTTP ${status}`) }),
  });
}

export function recordingExtension(uri: string) {
  return uri.split(/[?#]/, 1)[0]!.split(".").pop()?.toLowerCase() ?? "";
}

/** Sends and reads the body under one deadline; the caller's signal still cancels without a deadline error. */
export async function sendPhoneRequest(
  fetch: PhoneFetch,
  url: string,
  init: Omit<PhoneRequest, "redirect" | "signal">,
  signal: AbortSignal,
  messages: { readonly slow: () => string; readonly unreachable: () => string },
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
      message: timedOut ? messages.slow() : messages.unreachable(),
      cause,
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/** Transcribes finished recordings while this is still the chosen destination. */
export function createPhoneTranscriber(input: {
  readonly canSend: () => boolean;
  /** `check` throws once the recording is cancelled or the choice changes. */
  readonly transcribe: (uri: string, signal: AbortSignal, check: () => void) => Promise<string>;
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
          return input.transcribe(uri, signal, () => check(signal));
        },
      };
    },
  };
}
