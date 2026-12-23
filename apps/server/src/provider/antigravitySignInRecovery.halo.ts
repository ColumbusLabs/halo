// The 1.5 CLI's Keychain save can fail and leave the only token in `~/.gemini/antigravity-cli`,
// which Halo's isolated ACP profile sessions never read.

import type { AntigravitySettings } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as AcpErrors from "effect-acp/errors";

import { isAntigravitySignInRequiredError } from "./antigravityAuthSupport.ts";

export const ANTIGRAVITY_FALLBACK_TOKEN_MAX_AGE_MS = 2 * 60 * 60 * 1000;

const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);

const FallbackTokenFile = Schema.fromJsonString(
  Schema.Struct({
    token: Schema.Struct({
      refresh_token: Schema.NonEmptyString,
    }),
    auth_method: Schema.Literal("consumer"),
  }),
);
const decodeFallbackToken = Schema.decodeUnknownOption(FallbackTokenFile);

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const isNotASymlink = (error: PlatformError.PlatformError) =>
  isNotFound(error) || (error.reason.cause as NodeJS.ErrnoException | undefined)?.code === "EINVAL";

export interface AntigravitySignInRecovery {
  /** Copies the CLI's fallback sign-in into the profile. True when the profile now holds a Halo-recovered token. Never fails. */
  readonly recover: Effect.Effect<boolean>;
  /** Deliberate sign-out: write the signed-out marker, then discard a recovered copy. Never fails. */
  readonly markSignedOut: Effect.Effect<void>;
  /** Before a new sign-in: remove a recovered copy so the new sign-in decides the account. Never fails. */
  readonly discardRecovered: Effect.Effect<void>;
  /** After any successful start: remove the signed-out marker. Never fails. */
  readonly noteStarted: Effect.Effect<void>;
}

/** True for sign-in errors a retry on the same runtime can fix (ACP request errors only). */
export function isRecoverableAntigravitySignInError(error: unknown): boolean {
  return isAcpRequestError(error) && isAntigravitySignInRequiredError(error);
}

/** Runs start; on a recoverable error runs recover and, when it returns true, runs start exactly once more. */
export const startWithSignInRecovery = <A, E, R>(options: {
  readonly start: Effect.Effect<A, E, R>;
  readonly recover: Effect.Effect<boolean>;
  readonly canRecover: (error: E) => boolean;
}): Effect.Effect<A, E, R> =>
  options.start.pipe(
    Effect.catchIf(options.canRecover, (error) =>
      options.recover.pipe(Effect.flatMap((ok) => (ok ? options.start : Effect.fail(error)))),
    ),
  );

export const makeAntigravitySignInRecovery = Effect.fn("makeAntigravitySignInRecovery")(
  function* (input: {
    readonly platform: NodeJS.Platform;
    readonly authMethod: AntigravitySettings["authMethod"];
    readonly profileDirectory: string;
    readonly userHome: string;
  }): Effect.fn.Return<AntigravitySignInRecovery, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hostPlatform = yield* HostProcess.Platform;

    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const profileToken = path.join(acpDirectory, "antigravity-oauth-token");
    const recoveredMarker = path.join(input.profileDirectory, "halo-recovered-sign-in");
    const signedOutMarker = path.join(input.profileDirectory, "halo-signed-out");
    const source = path.join(
      input.userHome,
      ".gemini",
      "antigravity-cli",
      "antigravity-oauth-token",
    );

    const recover: Effect.Effect<boolean> = Effect.gen(function* () {
      if (input.platform !== "darwin" || input.authMethod !== "oauth-personal") {
        return false;
      }
      if (yield* fs.exists(signedOutMarker)) {
        return false;
      }
      if (yield* fs.exists(profileToken)) {
        return yield* fs.exists(recoveredMarker);
      }

      const linkTarget = yield* fs.readLink(source).pipe(
        Effect.asSome,
        Effect.catchIf(isNotASymlink, () => Effect.succeedNone),
      );
      if (Option.isSome(linkTarget)) {
        return false;
      }

      const stat = yield* fs.stat(source).pipe(
        Effect.asSome,
        Effect.catchIf(isNotFound, () => Effect.succeedNone),
      );
      if (Option.isNone(stat) || stat.value.type !== "File") {
        return false;
      }
      const mtime = stat.value.mtime;
      if (Option.isNone(mtime)) {
        return false;
      }
      const now = yield* Clock.currentTimeMillis;
      if (now - mtime.value.getTime() > ANTIGRAVITY_FALLBACK_TOKEN_MAX_AGE_MS) {
        return false;
      }

      const text = yield* fs.readFileString(source);
      if (Option.isNone(decodeFallbackToken(text))) {
        return false;
      }

      yield* fs.makeDirectory(acpDirectory, { recursive: true, mode: 0o700 });
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      yield* fs.writeFileString(recoveredMarker, timestamp);
      yield* writeFileStringAtomically({ filePath: profileToken, contents: text }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, hostPlatform),
      );
      yield* fs.chmod(profileToken, 0o600);

      yield* Effect.logInfo(
        "Recovered the Antigravity sign-in the CLI saved outside the Keychain.",
      );
      return true;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not recover the Antigravity CLI sign-in.", {
          reason: error.reason._tag,
        }).pipe(Effect.as(false)),
      ),
    );

    const discardRecovered: Effect.Effect<void> = Effect.gen(function* () {
      if (!(yield* fs.exists(recoveredMarker))) return;
      yield* fs.remove(profileToken, { force: true });
      yield* fs.remove(recoveredMarker, { force: true });
    }).pipe(Effect.ignore({ log: true }));

    const markSignedOut: Effect.Effect<void> = Effect.gen(function* () {
      yield* fs.makeDirectory(input.profileDirectory, { recursive: true });
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      yield* fs.writeFileString(signedOutMarker, timestamp);
      yield* discardRecovered;
    }).pipe(Effect.ignore({ log: true }));

    const noteStarted: Effect.Effect<void> = fs
      .remove(signedOutMarker, { force: true })
      .pipe(Effect.ignore({ log: true }));

    return {
      recover,
      markSignedOut,
      discardRecovered,
      noteStarted,
    };
  },
);
