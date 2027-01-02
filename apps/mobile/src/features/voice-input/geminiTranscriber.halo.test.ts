import { describe, expect, it, vi } from "vite-plus/test";

import {
  GEMINI_TRANSCRIBE_MODEL,
  checkGeminiKey,
  createGeminiTranscriber,
} from "./geminiTranscriber.halo";
import type { PhoneFetch as GeminiFetch } from "./phoneTranscriber.halo";

const KEY = "AIzaTestKeyThatMustNeverLeak";
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const completed = (text: string) =>
  reply(200, {
    status: "completed",
    steps: [{ type: "model_output", content: [{ type: "text", text, annotations: [] }] }],
  });

async function transcribe(
  fetch: GeminiFetch,
  options: { smart?: boolean; uri?: string; signal?: AbortSignal; canSend?: () => boolean } = {},
) {
  const transcriber = createGeminiTranscriber({
    apiKey: KEY,
    smart: options.smart ?? false,
    canSend: options.canSend ?? (() => true),
    readAudio: async () => "QUJD",
    fetch,
  });
  const signal = options.signal ?? new AbortController().signal;
  const prepared = await transcriber.prepare({ signal });
  return prepared.transcribe(options.uri ?? "file:///tmp/recording.m4a", { signal });
}

describe("Gemini transcription", () => {
  it("sends the recording inline with the key header and returns the transcript", async () => {
    const fetch = vi.fn<GeminiFetch>(async () => completed("Fix the build."));
    await expect(transcribe(fetch)).resolves.toBe("Fix the build.");

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers["x-goog-api-key"]).toBe(KEY);
    expect(JSON.parse(init.body as string)).toEqual({
      model: GEMINI_TRANSCRIBE_MODEL,
      store: false,
      input: [{ type: "audio", data: "QUJD", mime_type: "audio/m4a" }],
      generation_config: { transcription_config: { language_codes: [], mode: "verbatim" } },
    });
  });

  it("asks for smart mode only when Smart cleanup is on", async () => {
    const fetch = vi.fn<GeminiFetch>(async () => completed("Hi."));
    await transcribe(fetch, { smart: true });
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).generation_config).toEqual({
      transcription_config: { language_codes: [], mode: "smart" },
    });
  });

  it("joins every text part Gemini returns", async () => {
    const fetch = vi.fn<GeminiFetch>(async () =>
      reply(200, {
        status: "completed",
        steps: [
          { content: [{ type: "text", text: "One." }] },
          { content: [{ type: "text", text: "Two." }] },
        ],
      }),
    );
    await expect(transcribe(fetch)).resolves.toBe("One.\nTwo.");
  });

  it.each([
    [
      400,
      { error: { status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } },
      "rejected your API key",
    ],
    [403, { error: { status: "PERMISSION_DENIED" } }, "rejected your API key"],
    [429, { error: { status: "RESOURCE_EXHAUSTED" } }, "rate limit or quota"],
    [404, { error: { code: "not_found" } }, "isn’t available"],
    [503, "upstream connect error", "unavailable right now"],
    [400, { error: { code: "invalid_request" } }, "couldn’t transcribe"],
  ])("explains HTTP %i without exposing the key", async (status, body, message) => {
    const error = await transcribe(async () => reply(status, body)).catch(
      (cause: unknown) => cause,
    );
    expect(error).toMatchObject({ code: "transcription-failed" });
    expect(String((error as Error).message)).toContain(message);
    expect(JSON.stringify(error)).not.toContain(KEY);
  });

  it("fails clearly when the request never reaches Google", async () => {
    await expect(
      transcribe(async () => {
        throw new TypeError("Network request failed");
      }),
    ).rejects.toMatchObject({
      code: "transcription-failed",
      message: expect.stringContaining("Couldn’t reach Gemini"),
    });
  });

  it("fails an incomplete interaction instead of inserting nothing", async () => {
    await expect(
      transcribe(async () => reply(200, { status: "failed", steps: [] })),
    ).rejects.toMatchObject({ code: "transcription-failed" });
  });

  it("refuses formats Gemini can't read before uploading", async () => {
    const fetch = vi.fn<GeminiFetch>();
    await expect(transcribe(fetch, { uri: "file:///tmp/recording.caf" })).rejects.toMatchObject({
      code: "transcription-failed",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops the request when the recording is cancelled", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<GeminiFetch>(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    const pending = transcribe(fetch, { signal: controller.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("stops reading a slow response when the recording is cancelled", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<GeminiFetch>(async (_url, init) => ({
      ok: true,
      status: 200,
      text: () =>
        new Promise<string>((_resolve, reject) =>
          init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    }));
    const pending = transcribe(fetch, { signal: controller.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("returns an empty transcript for a completed interaction with no steps", async () => {
    await expect(transcribe(async () => reply(200, { status: "completed" }))).resolves.toBe("");
  });

  it("drops the result when the transcription choice changed meanwhile", async () => {
    let current = true;
    const pending = transcribe(
      async () => {
        current = false;
        return completed("Stale.");
      },
      { canSend: () => current },
    );
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });
});

describe("Gemini key check", () => {
  const signal = new AbortController().signal;
  it.each([
    [200, {}, "valid"],
    [400, { error: { details: [{ reason: "API_KEY_INVALID" }] } }, "rejected"],
    [404, {}, "model-unavailable"],
    [500, {}, "unreachable"],
  ] as const)("maps HTTP %i to %s", async (status, body, result) => {
    const fetch = vi.fn<GeminiFetch>(async () => reply(status, body));
    await expect(checkGeminiKey(KEY, fetch, signal)).resolves.toBe(result);
    expect(fetch.mock.calls[0]![0]).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TRANSCRIBE_MODEL}`,
    );
  });

  it("sends nothing once the check is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn<GeminiFetch>();
    await expect(checkGeminiKey(KEY, fetch, controller.signal)).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports an unreachable network", async () => {
    await expect(
      checkGeminiKey(
        KEY,
        async () => {
          throw new TypeError("offline");
        },
        signal,
      ),
    ).resolves.toBe("unreachable");
  });
});
