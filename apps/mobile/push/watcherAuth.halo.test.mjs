import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import { AuthAccessTokenType, AuthEnvironmentBootstrapTokenType } from "@t3tools/contracts/auth";
import { expect, test, vi } from "vitest";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { openWatcherSession } from "./watcherAuth.halo.mjs";
import { readAuthResponse } from "./watcher.mjs";
import { validateConfig } from "./watcher-core.mjs";

const config = {
  origin: "http://127.0.0.1:3773",
  pushUrl: "https://example.test/v1/events",
  environmentId: "env1",
  publishToken: "test-publisher",
  pairingCode: "test-code",
};
const token = {
  access_token: "test-token",
  scope: "orchestration:read",
  expires_in: 3600,
  token_type: "DPoP",
};

test("pairs once, saves a private key, and renews the same read-only device after restart", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "watcher-auth-"));
  const path = NodePath.join(dir, "watcher.json");
  try {
    vi.useFakeTimers({ toFake: ["Date"], now: 1800000000000 });
    let thumbprint;
    const paired = await openWatcherSession({ ...config }, path, async (url, options) => {
      expect(options.redirect).toBe("error");
      expect(options.body.get("subject_token_type")).toBe(AuthEnvironmentBootstrapTokenType);
      expect(options.body.get("scope")).toBe("orchestration:read");
      const verified = verifyDpopProof({
        proof: options.headers.dpop,
        method: "POST",
        url,
        nowEpochSeconds: 1800000000,
      });
      expect(verified.ok).toBe(true);
      thumbprint = verified.thumbprint;
      return Response.json(token);
    });
    expect(paired.t3Token).toBe(token.access_token);
    const raw = await NodeFSP.readFile(path, "utf8");
    expect(raw).not.toContain("test-code");
    expect((await NodeFSP.stat(path)).mode & 0o777).toBe(0o600);
    const saved = validateConfig(JSON.parse(raw));
    const renewed = await openWatcherSession(saved, path, async (url, options) => {
      expect(options.body.get("subject_token_type")).toBe(AuthAccessTokenType);
      expect(options.body.get("subject_token")).toBe(token.access_token);
      expect(options.body.has("scope")).toBe(false);
      expect(
        verifyDpopProof({
          proof: options.headers.dpop,
          method: "POST",
          url,
          expectedThumbprint: thumbprint,
          nowEpochSeconds: 1800000000,
        }).ok,
      ).toBe(true);
      return Response.json({ ...token, access_token: "renewed" });
    });
    await readAuthResponse(renewed, "/api/auth/session", "GET", "session", async (url, options) => {
      expect(options.headers.authorization).toBe("DPoP renewed");
      expect(
        verifyDpopProof({
          proof: options.headers.dpop,
          method: "GET",
          url: url.href,
          expectedThumbprint: thumbprint,
          expectedAccessToken: "renewed",
          nowEpochSeconds: 1800000000,
        }).ok,
      ).toBe(true);
      return Response.json({});
    });
    expect(await NodeFSP.readFile(path, "utf8")).toBe(raw);
    await expect(
      openWatcherSession(saved, path, async () => new Response(null, { status: 401 })),
    ).rejects.toMatchObject({ code: "session_auth" });
  } finally {
    vi.useRealTimers();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("refuses ambiguous credentials, bearer downgrades and broader scopes", async () => {
  expect(() => validateConfig({ ...config, t3Token: "other" })).toThrow();
  for (const invalid of [
    { token_type: "Bearer" },
    { scope: "orchestration:read orchestration:operate" },
  ]) {
    await expect(
      openWatcherSession({ ...config }, undefined, async () =>
        Response.json({ ...token, ...invalid }),
      ),
    ).rejects.toMatchObject({ code: "session_scope" });
  }
});

it.effect("renews before expiry even when the socket stays connected", () =>
  Effect.gen(function* () {
    const renewed = Promise.withResolvers();
    const dir = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "watcher-timer-"))),
      (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
    );
    const auth = yield* Effect.promise(() =>
      openWatcherSession(
        { ...config },
        NodePath.join(dir, "watcher.json"),
        async (_url, options) => {
          if (options.body.get("subject_token_type") === AuthAccessTokenType)
            renewed.resolve(options.body.get("subject_token"));
          return Response.json(token);
        },
      ),
    );
    yield* auth.keepAlive.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("45 minutes");
    expect(yield* Effect.promise(() => renewed.promise)).toBe(token.access_token);
  }).pipe(Effect.scoped),
);
