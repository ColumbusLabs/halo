import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import * as AcpErrors from "effect-acp/errors";

import { ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE } from "./antigravityAuthSupport.ts";
import {
  ANTIGRAVITY_FALLBACK_TOKEN_MAX_AGE_MS,
  isRecoverableAntigravitySignInError,
  makeAntigravitySignInRecovery,
  startWithSignInRecovery,
  type AntigravitySignInRecovery,
} from "./antigravitySignInRecovery.halo.ts";

const FIXED_NOW_MS = Date.UTC(2026, 5, 1, 12, 0, 0);

const VALID_FALLBACK_TOKEN = JSON.stringify({
  token: {
    access_token: "test-access",
    token_type: "Bearer",
    refresh_token: "test-refresh",
    expiry: "2026-06-01T13:00:00Z",
    expires_in: 3600,
  },
  auth_method: "consumer",
  id_token_email: "test@example.invalid",
});

const setupHarness = Effect.fn("setupHarness")(function* (options?: {
  readonly platform?: NodeJS.Platform;
  readonly authMethod?: "oauth-personal" | "oauth-business" | "gemini-api-key" | "agent-platform";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* TestClock.setTime(FIXED_NOW_MS);
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-recovery-" });
  const userHome = path.join(root, "home");
  const profileDirectory = path.join(root, "profile");
  const sourcePath = path.join(userHome, ".gemini", "antigravity-cli", "antigravity-oauth-token");
  const profileTokenPath = path.join(
    profileDirectory,
    "antigravity-acp",
    "antigravity-oauth-token",
  );
  const recoveredMarkerPath = path.join(profileDirectory, "halo-recovered-sign-in");
  const signedOutMarkerPath = path.join(profileDirectory, "halo-signed-out");

  const recovery: AntigravitySignInRecovery = yield* makeAntigravitySignInRecovery({
    platform: options?.platform ?? "darwin",
    authMethod: options?.authMethod ?? "oauth-personal",
    profileDirectory,
    userHome,
  });

  const writeSource = (contents: string, mtimeMs = FIXED_NOW_MS) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(sourcePath), { recursive: true });
      yield* fs.writeFileString(sourcePath, contents);
      const time = DateTime.toDateUtc(DateTime.makeUnsafe(mtimeMs));
      yield* fs.utimes(sourcePath, time, time);
    });

  return {
    fs,
    path,
    root,
    userHome,
    profileDirectory,
    sourcePath,
    profileTokenPath,
    recoveredMarkerPath,
    signedOutMarkerPath,
    recovery,
    writeSource,
  };
});

describe("Antigravity sign-in recovery", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("copies a fresh valid fallback token with 0600 permissions and a marker", () =>
      Effect.gen(function* () {
        const harness = yield* setupHarness();
        yield* harness.writeSource(VALID_FALLBACK_TOKEN);

        expect(yield* harness.recovery.recover).toBe(true);
        expect(yield* harness.fs.readFileString(harness.profileTokenPath)).toBe(
          VALID_FALLBACK_TOKEN,
        );
        expect(yield* harness.fs.exists(harness.recoveredMarkerPath)).toBe(true);
        if (!(yield* HostProcess.isWindows)) {
          const stat = yield* harness.fs.stat(harness.profileTokenPath);
          expect(stat.mode & 0o777).toBe(0o600);
        }
      }).pipe(Effect.scoped),
    );

    it.effect.each(["linux", "win32"] as const)("does nothing on %s", (platform) =>
      Effect.gen(function* () {
        const harness = yield* setupHarness({ platform });
        yield* harness.writeSource(VALID_FALLBACK_TOKEN);

        expect(yield* harness.recovery.recover).toBe(false);
        expect(yield* harness.fs.exists(harness.profileTokenPath)).toBe(false);
        expect(yield* harness.fs.exists(harness.recoveredMarkerPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect("does nothing for non-personal auth methods", () =>
      Effect.gen(function* () {
        const harness = yield* setupHarness({ authMethod: "gemini-api-key" });
        yield* harness.writeSource(VALID_FALLBACK_TOKEN);

        expect(yield* harness.recovery.recover).toBe(false);
        expect(yield* harness.fs.exists(harness.profileTokenPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect("refuses recovery while the signed-out marker exists", () =>
      Effect.gen(function* () {
        const harness = yield* setupHarness();
        yield* harness.writeSource(VALID_FALLBACK_TOKEN);
        yield* harness.fs.makeDirectory(harness.profileDirectory, { recursive: true });
        yield* harness.fs.writeFileString(harness.signedOutMarkerPath, "2026-06-01T11:00:00.000Z");

        expect(yield* harness.recovery.recover).toBe(false);
        expect(yield* harness.fs.exists(harness.profileTokenPath)).toBe(false);
        expect(yield* harness.fs.exists(harness.recoveredMarkerPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect("respects an existing profile token based on the recovered marker", () =>
      Effect.gen(function* () {
        const harness = yield* setupHarness();
        yield* harness.writeSource(VALID_FALLBACK_TOKEN);
        yield* harness.fs.makeDirectory(harness.path.dirname(harness.profileTokenPath), {
          recursive: true,
        });
        yield* harness.fs.writeFileString(harness.profileTokenPath, "existing-profile-token");

        expect(yield* harness.recovery.recover).toBe(false);
        expect(yield* harness.fs.readFileString(harness.profileTokenPath)).toBe(
          "existing-profile-token",
        );

        yield* harness.fs.writeFileString(harness.recoveredMarkerPath, "2026-06-01T11:30:00.000Z");
        expect(yield* harness.recovery.recover).toBe(true);
        expect(yield* harness.fs.readFileString(harness.profileTokenPath)).toBe(
          "existing-profile-token",
        );
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "missing file",
        setup: () => Effect.void,
      },
      {
        name: "malformed JSON",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          harness.writeSource("{not-json"),
      },
      {
        name: "missing refresh_token",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          harness.writeSource(
            JSON.stringify({ token: { access_token: "test-access" }, auth_method: "consumer" }),
          ),
      },
      {
        name: "empty refresh_token",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          harness.writeSource(
            JSON.stringify({ token: { refresh_token: "" }, auth_method: "consumer" }),
          ),
      },
      {
        name: "wrong auth_method",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          harness.writeSource(
            JSON.stringify({
              token: { refresh_token: "test-refresh" },
              auth_method: "oauth-personal",
            }),
          ),
      },
      {
        name: "stale mtime (3 hours old)",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          harness.writeSource(
            VALID_FALLBACK_TOKEN,
            FIXED_NOW_MS - (ANTIGRAVITY_FALLBACK_TOKEN_MAX_AGE_MS + 60 * 60 * 1000),
          ),
      },
      {
        name: "symlink to a valid token",
        setup: (harness: Effect.Success<ReturnType<typeof setupHarness>>) =>
          Effect.gen(function* () {
            const target = harness.path.join(harness.root, "real-token");
            yield* harness.fs.writeFileString(target, VALID_FALLBACK_TOKEN);
            const time = DateTime.toDateUtc(DateTime.makeUnsafe(FIXED_NOW_MS));
            yield* harness.fs.utimes(target, time, time);
            yield* harness.fs.makeDirectory(harness.path.dirname(harness.sourcePath), {
              recursive: true,
            });
            yield* harness.fs.symlink(target, harness.sourcePath);
          }),
      },
    ])("rejects $name", ({ setup }) =>
      Effect.gen(function* () {
        const harness = yield* setupHarness();
        yield* setup(harness);

        expect(yield* harness.recovery.recover).toBe(false);
        expect(yield* harness.fs.exists(harness.profileTokenPath)).toBe(false);
        expect(yield* harness.fs.exists(harness.recoveredMarkerPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect("markSignedOut writes the signed-out marker and removes only recovered tokens", () =>
      Effect.gen(function* () {
        const recoveredHarness = yield* setupHarness();
        yield* recoveredHarness.writeSource(VALID_FALLBACK_TOKEN);
        expect(yield* recoveredHarness.recovery.recover).toBe(true);

        yield* recoveredHarness.recovery.markSignedOut;
        expect(yield* recoveredHarness.fs.exists(recoveredHarness.signedOutMarkerPath)).toBe(true);
        expect(yield* recoveredHarness.fs.exists(recoveredHarness.profileTokenPath)).toBe(false);
        expect(yield* recoveredHarness.fs.exists(recoveredHarness.recoveredMarkerPath)).toBe(false);

        const cliHarness = yield* setupHarness();
        yield* cliHarness.fs.makeDirectory(cliHarness.path.dirname(cliHarness.profileTokenPath), {
          recursive: true,
        });
        yield* cliHarness.fs.writeFileString(cliHarness.profileTokenPath, "cli-written-token");

        yield* cliHarness.recovery.markSignedOut;
        expect(yield* cliHarness.fs.exists(cliHarness.signedOutMarkerPath)).toBe(true);
        expect(yield* cliHarness.fs.readFileString(cliHarness.profileTokenPath)).toBe(
          "cli-written-token",
        );
      }).pipe(Effect.scoped),
    );

    it.effect(
      "discardRecovered removes a recovered token and marker and is a no-op otherwise",
      () =>
        Effect.gen(function* () {
          const recoveredHarness = yield* setupHarness();
          yield* recoveredHarness.writeSource(VALID_FALLBACK_TOKEN);
          expect(yield* recoveredHarness.recovery.recover).toBe(true);

          yield* recoveredHarness.recovery.discardRecovered;
          expect(yield* recoveredHarness.fs.exists(recoveredHarness.profileTokenPath)).toBe(false);
          expect(yield* recoveredHarness.fs.exists(recoveredHarness.recoveredMarkerPath)).toBe(
            false,
          );

          const unrecoveredHarness = yield* setupHarness();
          yield* unrecoveredHarness.fs.makeDirectory(
            unrecoveredHarness.path.dirname(unrecoveredHarness.profileTokenPath),
            { recursive: true },
          );
          yield* unrecoveredHarness.fs.writeFileString(
            unrecoveredHarness.profileTokenPath,
            "cli-written-token",
          );

          yield* unrecoveredHarness.recovery.discardRecovered;
          expect(
            yield* unrecoveredHarness.fs.readFileString(unrecoveredHarness.profileTokenPath),
          ).toBe("cli-written-token");
        }).pipe(Effect.scoped),
    );

    it.effect("noteStarted removes the signed-out marker and is a no-op when absent", () =>
      Effect.gen(function* () {
        const harness = yield* setupHarness();
        yield* harness.recovery.noteStarted;
        expect(yield* harness.fs.exists(harness.signedOutMarkerPath)).toBe(false);

        yield* harness.recovery.markSignedOut;
        expect(yield* harness.fs.exists(harness.signedOutMarkerPath)).toBe(true);

        yield* harness.recovery.noteStarted;
        expect(yield* harness.fs.exists(harness.signedOutMarkerPath)).toBe(false);
      }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "startWithSignInRecovery retries once on recoverable failure when recover succeeds",
    () =>
      Effect.gen(function* () {
        let starts = 0;
        let recovers = 0;
        const value = yield* startWithSignInRecovery({
          start: Effect.suspend(() => {
            starts += 1;
            return starts === 1 ? Effect.fail("auth-required") : Effect.succeed("started");
          }),
          recover: Effect.sync(() => {
            recovers += 1;
            return true;
          }),
          canRecover: (error) => error === "auth-required",
        });
        expect(value).toBe("started");
        expect(starts).toBe(2);
        expect(recovers).toBe(1);
      }),
  );

  it.effect("startWithSignInRecovery keeps the original error when recover returns false", () =>
    Effect.gen(function* () {
      let starts = 0;
      let recovers = 0;
      const result = yield* startWithSignInRecovery({
        start: Effect.suspend(() => {
          starts += 1;
          return Effect.fail("original-error");
        }),
        recover: Effect.sync(() => {
          recovers += 1;
          return false;
        }),
        canRecover: () => true,
      }).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toBe("original-error");
      }
      expect(starts).toBe(1);
      expect(recovers).toBe(1);
    }),
  );

  it.effect("startWithSignInRecovery skips recover when canRecover is false", () =>
    Effect.gen(function* () {
      let starts = 0;
      let recovers = 0;
      const result = yield* startWithSignInRecovery({
        start: Effect.suspend(() => {
          starts += 1;
          return Effect.fail("non-recoverable");
        }),
        recover: Effect.sync(() => {
          recovers += 1;
          return true;
        }),
        canRecover: () => false,
      }).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toBe("non-recoverable");
      }
      expect(starts).toBe(1);
      expect(recovers).toBe(0);
    }),
  );

  it.effect("startWithSignInRecovery fails with the second error without looping", () =>
    Effect.gen(function* () {
      let starts = 0;
      let recovers = 0;
      const result = yield* startWithSignInRecovery({
        start: Effect.suspend(() => {
          starts += 1;
          return Effect.fail(starts === 1 ? "first-error" : "second-error");
        }),
        recover: Effect.sync(() => {
          recovers += 1;
          return true;
        }),
        canRecover: () => true,
      }).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toBe("second-error");
      }
      expect(starts).toBe(2);
      expect(recovers).toBe(1);
    }),
  );

  it("isRecoverableAntigravitySignInError matches only ACP request sign-in errors", () => {
    expect(isRecoverableAntigravitySignInError(AcpErrors.AcpRequestError.authRequired())).toBe(
      true,
    );
    expect(
      isRecoverableAntigravitySignInError(
        AcpErrors.AcpRequestError.internalError(
          "No browser is available here (no graphical display is available to open a browser).",
        ),
      ),
    ).toBe(true);
    expect(
      isRecoverableAntigravitySignInError(
        new AcpErrors.AcpTransportError({
          detail: ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE,
          cause: undefined,
        }),
      ),
    ).toBe(false);
    expect(
      isRecoverableAntigravitySignInError(
        AcpErrors.AcpRequestError.internalError("Some other internal error"),
      ),
    ).toBe(false);
  });
});
