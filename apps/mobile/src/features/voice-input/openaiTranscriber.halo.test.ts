import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  OPENAI_TRANSCRIBE_MODEL,
  checkOpenaiKey,
  createOpenaiTranscriber,
} from "./openaiTranscriber.halo";
import type { PhoneFetch } from "./phoneTranscriber.halo";

const KEY = "sk-TestKeyThatMustNeverLeak";
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

type Audio = { size: number; type: string; bytes: () => Promise<Uint8Array> };
const recording = (overrides: Partial<Audio> = {}): Audio => ({
  size: 3,
  type: "audio/mp4",
  bytes: async () => new TextEncoder().encode("abc"),
  ...overrides,
});

// React Native's FormData keeps an object part as it is; Node's would turn it into a string.
class PhoneFormData {
  readonly parts = new Map<string, unknown>();
  append(name: string, value: unknown) {
    this.parts.set(name, value);
  }
}
beforeEach(() => {
  vi.stubGlobal("FormData", PhoneFormData);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function transcribe(
  fetch: PhoneFetch,
  options: { uri?: string; readAudio?: () => Audio; canSend?: () => boolean } = {},
) {
  const transcriber = createOpenaiTranscriber({
    apiKey: KEY,
    canSend: options.canSend ?? (() => true),
    readAudio: options.readAudio ?? (() => recording()),
    fetch,
  });
  const signal = new AbortController().signal;
  const prepared = await transcriber.prepare({ signal });
  return prepared.transcribe(options.uri ?? "file:///tmp/recording.m4a", { signal });
}

describe("OpenAI transcription", () => {
  it("uploads the recording as a named file with the key header and returns the transcript", async () => {
    const fetch = vi.fn<PhoneFetch>(async () => reply(200, { text: "Fix the build." }));
    await expect(transcribe(fetch)).resolves.toBe("Fix the build.");

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    // The boundary header comes from fetch itself; setting a content type would break the upload.
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}` });
    const { parts } = init.body as unknown as PhoneFormData;
    expect(parts.get("model")).toBe(OPENAI_TRANSCRIBE_MODEL);
    // Expo's fetch takes the filename and type from the part itself; OpenAI reads the format there.
    const file = parts.get("file") as Audio & { name: string };
    expect(file.name).toBe("recording.m4a");
    expect(file.type).toBe("audio/mp4");
    expect(new TextDecoder().decode(await file.bytes())).toBe("abc");
  });

  it.each([
    [
      "cannot be opened",
      () => {
        throw new Error("bad path");
      },
    ],
    [
      "fails while reading",
      () => recording({ bytes: () => Promise.reject(new Error("unlinked")) }),
    ],
  ])("blames the recording, not the connection, when it %s", async (_name, readAudio) => {
    const fetch = vi.fn<PhoneFetch>();
    await expect(transcribe(fetch, { readAudio })).rejects.toThrow("couldn’t be read");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends nothing when the choice changes while the recording is read", async () => {
    const fetch = vi.fn<PhoneFetch>();
    let chosen = true;
    const readAudio = () =>
      recording({
        bytes: async () => {
          chosen = false;
          return new Uint8Array([1]);
        },
      });
    await expect(transcribe(fetch, { readAudio, canSend: () => chosen })).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, "rejected your API key"],
    [403, "rejected your API key"],
    [404, "isn’t available"],
    [429, "limit or quota"],
    [500, "unavailable right now"],
    [400, "couldn’t transcribe"],
  ])("explains HTTP %i without echoing the response", async (status, message) => {
    const fetch = vi.fn<PhoneFetch>(async () =>
      reply(status, { error: { message: `bad ${KEY}` } }),
    );
    const error = await transcribe(fetch).catch((cause) => cause);
    expect(error).toMatchObject({ code: "transcription-failed" });
    expect(error.message).toContain(message);
    expect(`${error.message} ${error.cause?.message}`).not.toContain(KEY);
  });

  it("rejects a response without a transcript", async () => {
    const fetch = vi.fn<PhoneFetch>(async () => reply(200, { nope: true }));
    await expect(transcribe(fetch)).rejects.toThrow("couldn’t read");
  });

  it.each([
    ["a format OpenAI can't read", { uri: "file:///tmp/recording.caf" }, "format"],
    ["an empty recording", { readAudio: () => recording({ size: 0 }) }, "couldn’t be read"],
    ["a recording over 25 MB", { readAudio: () => recording({ size: 25_000_001 }) }, "too large"],
  ])("sends nothing for %s", async (_name, options, message) => {
    const fetch = vi.fn<PhoneFetch>();
    await expect(transcribe(fetch, options)).rejects.toThrow(message);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends nothing once another destination is chosen", async () => {
    const fetch = vi.fn<PhoneFetch>();
    await expect(transcribe(fetch, { canSend: () => false })).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("OpenAI key check", () => {
  const check = (status: number, body: unknown = {}) => {
    const fetch = vi.fn<PhoneFetch>(async () => reply(status, body));
    return checkOpenaiKey(KEY, fetch, new AbortController().signal);
  };
  const missingScope = (scope: string) => ({
    error: { message: `You have insufficient permissions. Missing scopes: ${scope}.` },
  });

  it("asks for the transcription model with the key header", async () => {
    const fetch = vi.fn<PhoneFetch>(async () => reply(200, {}));
    await expect(checkOpenaiKey(KEY, fetch, new AbortController().signal)).resolves.toBe("valid");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://api.openai.com/v1/models/${OPENAI_TRANSCRIBE_MODEL}`);
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}` });
  });

  it.each([401, 403])(
    "accepts a restricted key that may not list models (HTTP %i)",
    async (status) => {
      await expect(check(status, missingScope("api.model.read"))).resolves.toBe("valid");
    },
  );

  it("separates a bad key, a missing model and an outage", async () => {
    await expect(check(401)).resolves.toBe("rejected");
    await expect(check(403, missingScope("api.other.write"))).resolves.toBe("rejected");
    await expect(check(404)).resolves.toBe("model-unavailable");
    await expect(check(503)).resolves.toBe("unreachable");
    await expect(
      checkOpenaiKey(
        KEY,
        async () => {
          throw new Error("offline");
        },
        new AbortController().signal,
      ),
    ).resolves.toBe("unreachable");
  });
});
