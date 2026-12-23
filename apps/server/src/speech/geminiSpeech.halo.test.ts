import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as CloudSpeechGemini from "./geminiSpeech.halo.ts";

const testLayer = CloudSpeech.layer.pipe(
  Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
  Layer.provide(NodeServices.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
);

const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);

const completed = (...content: ReadonlyArray<{ type: string; text?: string }>) =>
  Response.json({
    status: "completed",
    steps: [{ type: "user_input" }, { type: "model_output", content }],
  });

const okModelMetadata: typeof fetch = async () =>
  Response.json({ name: "models/gemini-transcribe-1" });

const saveGeminiKey = (
  service: CloudSpeech.CloudSpeech["Service"],
  key = "google-key",
  upstream: typeof fetch = okModelMetadata,
) =>
  service
    .setKey("gemini", Redacted.make(key))
    .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

const transcribe = (
  service: CloudSpeech.CloudSpeech["Service"],
  upstream: typeof fetch,
  options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
) =>
  service
    .transcribe("gemini", pcm, options)
    .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

it.effect(
  "sends the recording to Gemini with the saved Google key and asks it not to store it",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () =>
        completed({ type: "text", text: "uh, open the halow repo" }, { type: "thought" }),
      );
      const service = yield* CloudSpeech.CloudSpeech;
      expect(yield* Effect.flip(transcribe(service, upstream))).toMatchObject({
        provider: "gemini",
        reason: "missing-key",
      });
      expect(upstream).not.toHaveBeenCalled();
      yield* saveGeminiKey(service);
      expect((yield* service.configured()).gemini).toBe(true);

      expect(
        yield* transcribe(service, upstream, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechCustomWords: [{ term: "Halo", aliases: ["halow"] }],
          speechHints: ["Secret project"],
        }),
      ).toBe("open the Halo repo");

      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-goog-api-key")).toBe("google-key");
      expect(headers.has("authorization")).toBe(false);
      expect(headers.get("content-type")).toContain("application/json");
      const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
      const wav = Buffer.from(body.input[0].data, "base64");
      expect(body).toEqual({
        model: "gemini-transcribe-1",
        store: false,
        input: [{ type: "audio", data: wav.toString("base64"), mime_type: "audio/wav" }],
        generation_config: { transcription_config: { language_codes: [], mode: "verbatim" } },
      });
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readUInt32LE(24)).toBe(16_000);
      expect(wav.readInt16LE(46)).toBe(16384);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("sends an original M4A recording to Gemini as it arrived", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async () => completed({ type: "text", text: "hi" }));
    const service = yield* CloudSpeech.CloudSpeech;
    yield* saveGeminiKey(service);
    const m4a = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32]);

    yield* service
      .transcribe("gemini", m4a, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, undefined, "m4a")
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    const body = JSON.parse(
      new TextDecoder().decode(upstream.mock.calls[0]![1]?.body as Uint8Array),
    );
    expect(body.input).toEqual([
      { type: "audio", data: Buffer.from(m4a).toString("base64"), mime_type: "audio/m4a" },
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("passes an explicit dictation language to Gemini and keeps auto empty", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async () => completed({ type: "text", text: "bonjour" }));
    const service = yield* CloudSpeech.CloudSpeech;
    yield* saveGeminiKey(service);

    yield* transcribe(service, upstream, {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: "fr",
    });
    const explicitBody = JSON.parse(
      new TextDecoder().decode(upstream.mock.calls[0]![1]?.body as Uint8Array),
    );
    expect(explicitBody.generation_config.transcription_config.language_codes).toEqual(["fr-FR"]);

    yield* transcribe(service, upstream, {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: "xx-unsupported",
    });
    const fallbackBody = JSON.parse(
      new TextDecoder().decode(upstream.mock.calls[1]![1]?.body as Uint8Array),
    );
    expect(fallbackBody.generation_config.transcription_config.language_codes).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  { name: "a refused key", status: 401, body: "{}", reason: "rejected-key" },
  { name: "a forbidden key", status: 403, body: "{}", reason: "rejected-key" },
  {
    name: "an invalid key",
    status: 400,
    body: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
    reason: "rejected-key",
  },
  { name: "a bad request", status: 400, body: "{}", reason: "unavailable" },
  { name: "a spent quota", status: 429, body: "{}", reason: "rate-limit" },
  { name: "a missing model", status: 404, body: "{}", reason: "model-unavailable" },
  { name: "a server error", status: 500, body: "{}", reason: "unavailable" },
  {
    name: "an unfinished interaction",
    status: 200,
    body: '{"status":"failed"}',
    reason: "unavailable",
  },
  { name: "an unreadable reply", status: 200, body: "<html>", reason: "unavailable" },
])("reports $name as $reason without Google's reply text", ({ status, body, reason }) =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech;
    yield* saveGeminiKey(service);
    const error = yield* Effect.flip(
      transcribe(service, async () => new Response(body, { status })),
    );
    expect(error).toMatchObject({ _tag: "CloudSpeechError", provider: "gemini", reason });
    expect(error.message).not.toContain("API_KEY_INVALID");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("never sends the saved Google key back to clients", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* saveGeminiKey(service);
    const saved = yield* settings.getSettings;
    expect(
      JSON.stringify(
        ServerSettings.redactServerSettingsForClient(saved, { secretReferences: true }),
      ),
    ).not.toContain("google-key");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps a recording too long for Gemini's request limit on the Mac", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech;
    yield* saveGeminiKey(service);
    const upstream = vi.fn<typeof fetch>(async () => completed({ type: "text", text: "hi" }));
    // Just past the cap: 16-bit WAV is two bytes a sample plus its header.
    const samples = new Float32Array(Math.ceil(CloudSpeechGemini.MAX_GEMINI_WAV_BYTES / 2));
    const error = yield* Effect.flip(
      service
        .transcribe("gemini", new Uint8Array(samples.buffer), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(error).toMatchObject({ _tag: "SpeechInvalidAudioError" });
    expect(upstream).not.toHaveBeenCalled();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("honors smart cleanup from server settings and per-request options", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async () => completed({ type: "text", text: "hello" }));
    const service = yield* CloudSpeech.CloudSpeech;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* saveGeminiKey(service);

    yield* settings.updateSettings({ haloGeminiSmartCleanup: true });
    yield* transcribe(service, upstream);
    const smartBody = JSON.parse(
      new TextDecoder().decode(upstream.mock.calls[0]![1]?.body as Uint8Array),
    );
    expect(smartBody.generation_config.transcription_config.mode).toBe("smart");

    yield* transcribe(service, upstream, {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      geminiSmartCleanup: false,
    });
    const verbatimOverrideBody = JSON.parse(
      new TextDecoder().decode(upstream.mock.calls[1]![1]?.body as Uint8Array),
    );
    expect(verbatimOverrideBody.generation_config.transcription_config.mode).toBe("verbatim");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("verifies a Gemini API key against the model endpoint before saving", () =>
  Effect.gen(function* () {
    const verify = vi.fn<typeof fetch>(okModelMetadata);
    const service = yield* CloudSpeech.CloudSpeech;
    yield* saveGeminiKey(service, "valid-google-key", verify);
    expect((yield* service.configured()).gemini).toBe(true);
    const [url, init] = verify.mock.calls[0]!;
    expect(String(url)).toBe(CloudSpeechGemini.GEMINI_MODEL_URL);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("valid-google-key");

    // Removing the key skips remote verification.
    yield* service.setKey("gemini", null);
    expect((yield* service.configured()).gemini).toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  { name: "a rejected key", status: 401, body: "{}", reason: "rejected-key" },
  {
    name: "an invalid key",
    status: 400,
    body: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
    reason: "rejected-key",
  },
  { name: "a missing model", status: 404, body: "{}", reason: "model-unavailable" },
  { name: "a server failure", status: 503, body: "{}", reason: "unavailable" },
])("refuses to save a Gemini key on $name ($reason)", ({ status, body, reason }) =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech;
    const error = yield* Effect.flip(
      saveGeminiKey(service, "bad-key", async () => new Response(body, { status })),
    );
    expect(error).toMatchObject({ _tag: "CloudSpeechError", provider: "gemini", reason });
    expect((yield* service.configured()).gemini).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);
