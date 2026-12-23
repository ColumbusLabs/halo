import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@t3tools/shared/shell";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type CloudLaunch = NonNullable<ProviderInstance["codexCloud"]>;
type PreparedLaunch = Exclude<Effect.Success<CloudLaunch>, { readonly reason: string }>;
type Instance = Pick<
  ProviderInstance,
  "instanceId" | "driverKind" | "enabled" | "codexCloud" | "auth"
> & {
  readonly snapshot: Pick<ProviderInstance["snapshot"], "getSnapshot">;
};

export const codexCloudLaunch = Effect.fn("CodexCloudCli.prepare")(function* ({
  binaryPath,
  homePath,
  environment,
  check,
  path,
  launchArgs,
}: {
  readonly binaryPath: string;
  readonly homePath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly path: Path.Path;
  readonly launchArgs?: string;
  readonly check: (binary: string, env: Record<string, string>) => PreparedLaunch["check"];
}): Effect.fn.Return<Effect.Success<CloudLaunch>> {
  if (launchArgs?.trim() || environment.T3CODE_CODEX_LAUNCH_ARGS?.trim()) {
    return {
      reason: "Choose a Codex CLI instance without custom launch arguments for Codex Cloud.",
    };
  }
  // Re-read PATH when a turn starts. A CLI installation can change it after the
  // driver is created. Never search the project directory or inherit API keys.
  const delimiter = path.sep === "/" ? ":" : ";";
  const env: Record<string, string> = { CODEX_HOME: homePath };
  for (const [name, value] of Object.entries(environment)) {
    if (!value) continue;
    if (name.toUpperCase() === "PATH") {
      env.PATH = value.split(delimiter).filter(path.isAbsolute).join(delimiter);
    } else if (
      /^(HOME|USERPROFILE|SYSTEMROOT|TMPDIR|TMP|TEMP|LANG|LC_ALL|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i.test(
        name,
      )
    ) {
      env[name] = value;
    }
  }
  const unavailable = { reason: "Choose an installed Codex CLI executable on this host." };
  const command = path.basename(binaryPath) === binaryPath ? binaryPath : path.resolve(binaryPath);
  if (!path.isAbsolute(command) && !env.PATH) return unavailable;
  const platform = yield* HostProcess.Platform;
  const resolve = yield* SpawnExecutableResolution;
  const found = yield* Effect.promise(async () => resolve(command, platform, env));
  if (!found || !path.isAbsolute(found)) return unavailable;
  const resolved = yield* resolveSpawnCommand(found, [], { env, bypassNpmShim: true });
  if (resolved.shell || !path.isAbsolute(resolved.command)) return unavailable;
  return {
    binaryPath: resolved.command,
    homePath,
    environment: env,
    check: check(resolved.command, env),
  };
});

type Capability =
  | { readonly available: true; readonly binding: string }
  | {
      readonly available: false;
      readonly reason: string;
    };

export type CodexCloudCliEvent =
  | { readonly type: "thread"; readonly threadId: string }
  | { readonly type: "started" }
  | { readonly type: "message" | "activity"; readonly text: string };

export type CodexCloudCliResult = {
  readonly status: "completed" | "canceled" | "failed" | "needsInput" | "uncertain";
  readonly message?: string;
};

interface Run {
  readonly instance: Instance;
  readonly binding: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly imagePaths?: readonly string[] | undefined;
  readonly threadId?: string | undefined;
  readonly environmentId?: string | undefined;
  readonly model?: string | undefined;
  readonly stop: Deferred.Deferred<void>;
  readonly onEvent: (event: CodexCloudCliEvent) => Effect.Effect<void>;
}

export class CodexCloudCli extends Context.Service<
  CodexCloudCli,
  {
    readonly getCodexCloudCapability: (instance: Instance) => Effect.Effect<Capability>;
    readonly runCodexCloud: (input: Run) => Effect.Effect<CodexCloudCliResult>;
  }
>()("t3/cloud/CodexCloudCli.halo/CodexCloudCli") {}

const isThreadId = Schema.is(Schema.String.check(Schema.isUUID()));
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      thread_id: optionalText,
      message: optionalText,
      error: Schema.optional(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Struct({ message: optionalText })])),
      ),
      item: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            type: Schema.String,
            text: optionalText,
          }),
        ),
      ),
    }),
  ),
);

const uncertain: CodexCloudCliResult = {
  status: "uncertain",
  message: "Check the Codex Cloud thread before retrying. The outcome could not be confirmed.",
};

const needsInput: CodexCloudCliResult = {
  status: "needsInput",
  message: "Open the thread in an interactive Codex client to approve or answer the request.",
};
const waitingForInput = /waiting for approval or user input/i;

function diagnostic(message: string, failed: boolean): CodexCloudCliResult {
  if (waitingForInput.test(message)) return needsInput;
  if (/already has an active turn/i.test(message)) {
    return { status: "uncertain", message: "This Codex Cloud thread already has an active turn." };
  }
  // A bare error or stderr message can describe a retry or a dropped connection
  // after submission. Only turn.failed establishes a terminal failure.
  if (!failed) return uncertain;
  if (/usage limit|rate limit|quota|out of credits/i.test(message)) {
    return { status: "failed", message: "Codex Cloud reported a usage limit." };
  }
  if (/log in|sign in|login|unauthorized|authentication/i.test(message)) {
    return { status: "failed", message: "Check this Codex CLI instance’s ChatGPT sign-in." };
  }
  if (/environment/i.test(message)) {
    return { status: "failed", message: "Check the saved environment in Codex Cloud." };
  }
  return { status: "failed", message: "Codex Cloud could not run this turn." };
}

function activity(type: string): string | undefined {
  switch (type) {
    case "command_execution":
      return "Ran a command";
    case "file_change":
      return "Changed files";
    case "mcp_tool_call":
      return "Used a tool";
    case "collab_tool_call":
      return "Worked with another agent";
    case "web_search":
      return "Searched the web";
    case "todo_list":
      return "Updated the plan";
    default:
      return undefined;
  }
}

export function isCodexCloudOption(value: string) {
  return /^[a-z0-9_][a-z0-9_.:/-]{0,255}$/i.test(value);
}

function argumentsFor(input: Run, path: Path.Path) {
  const args = input.threadId === undefined ? ["exec", "--cloud"] : ["exec", "resume", "--cloud"];
  // Both parsers split on commas. --json terminates exec's variadic --image
  // before it can consume the stdin marker as another file.
  for (const file of input.imagePaths ?? []) {
    if (!path.isAbsolute(file) || /[,\0\r\n]/.test(file)) return null;
    args.push("--image", file);
  }
  args.push("--json");
  if (input.threadId !== undefined) {
    if (
      !isThreadId(input.threadId) ||
      input.environmentId !== undefined ||
      input.model !== undefined
    )
      return null;
    return [...args, input.threadId, "-"];
  }
  for (const [flag, value] of [
    ["--env", input.environmentId],
    ["-m", input.model],
  ] as const) {
    if (value === undefined) continue;
    if (!isCodexCloudOption(value)) return null;
    args.push(flag, value);
  }
  return [...args, "-"];
}

const encodeIdentity = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;

  const capability = Effect.fn("CodexCloudCli.capability")(function* (
    instance: Instance,
    fresh = false,
  ): Effect.fn.Return<
    | Extract<Capability, { available: false }>
    | { available: true; binding: string; launch: PreparedLaunch }
  > {
    if (!instance.codexCloud || !instance.enabled || instance.driverKind !== "codex") {
      return { available: false, reason: "Select an enabled Codex CLI instance." };
    }
    const launch = yield* instance.codexCloud;
    if ("reason" in launch) return { available: false, reason: launch.reason };
    const snapshot = yield* fresh ? launch.check : instance.snapshot.getSnapshot;
    if (
      !snapshot ||
      !snapshot.enabled ||
      !snapshot.installed ||
      snapshot.availability === "unavailable" ||
      snapshot.status === "error" ||
      snapshot.status === "disabled" ||
      snapshot.instanceId !== instance.instanceId ||
      snapshot.driver !== instance.driverKind
    ) {
      return {
        available: false,
        reason: "Codex CLI is unavailable. Refresh the provider and try again.",
      };
    }
    const { version, auth } = snapshot;
    if (!version || !parseSemver(version) || compareSemverVersions(version, "0.175.0") < 0) {
      return { available: false, reason: "Codex Cloud requires Codex CLI 0.175.0 or newer." };
    }
    if (
      auth.status !== "authenticated" ||
      auth.type !== "chatgpt" ||
      auth.endpoint ||
      !auth.email ||
      !auth.workspaceId
    ) {
      return {
        available: false,
        reason: "Sign in with ChatGPT and refresh the Codex CLI provider to verify its workspace.",
      };
    }
    const identity = encodeIdentity([
      instance.instanceId,
      launch.homePath,
      auth.email.toLowerCase(),
      auth.workspaceId,
    ]);
    const binding = yield* digest
      .digestHex(Digest.sha256, new TextEncoder().encode(identity))
      .pipe(Effect.orElseSucceed(() => null));
    return binding
      ? { available: true, binding, launch }
      : { available: false, reason: "Could not verify the Codex Cloud account." };
  });

  const execute = Effect.fn("CodexCloudCli.execute")(
    function* (input: Run) {
      const { instance, stop, onEvent } = input;
      const args = argumentsFor(input, path);
      if (!args || !input.prompt.trim())
        return { status: "failed", message: "Invalid Codex Cloud request." } as const;
      if (yield* Deferred.isDone(stop)) return { status: "canceled" } as const;
      const verified = yield* Effect.raceFirst(
        capability(instance, true),
        Deferred.await(stop).pipe(Effect.as(null)),
      );
      if (verified === null) return { status: "canceled" } as const;
      if (!verified.available) return { status: "failed", message: verified.reason } as const;
      if (verified.binding !== input.binding)
        return {
          status: "failed",
          message: "The Codex Cloud account or workspace changed.",
        } as const;
      if (yield* Deferred.isDone(stop)) return { status: "canceled" } as const;
      const { launch } = verified;
      const child = yield* spawner
        .spawn(
          ChildProcess.make(launch.binaryPath, args, {
            cwd: input.cwd,
            env: launch.environment,
            extendEnv: false,
            shell: false,
            stdin: { stream: Stream.make(new TextEncoder().encode(input.prompt)) },
            killSignal: "SIGINT",
            forceKillAfter: "5 seconds",
          }),
        )
        .pipe(Effect.orElseSucceed(() => null));
      if (!child)
        return { status: "failed", message: "Could not start the selected Codex CLI." } as const;

      let threadId: string | undefined;
      let started = false;
      let completed = false;
      let invalid = false;
      let failure: CodexCloudCliResult | undefined;
      let waiting = false;
      let stderr = "";
      let sawOutput = false;
      let activityCount = 0;
      let textLeft = 500_000;
      const turnStarted = yield* Deferred.make<void>();
      yield* Deferred.await(stop).pipe(
        Effect.andThen(Deferred.await(turnStarted).pipe(Effect.timeoutOption("5 seconds"))),
        Effect.andThen(
          Effect.gen(function* () {
            if (!(yield* child.isRunning)) return;
            yield* child.kill({ killSignal: "SIGINT", forceKillAfter: "10 seconds" });
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );

      // A command's JSONL item may contain arbitrary output. Cap the partial frame before
      // splitting lines, discard oversized items, and never pass command or tool data through.
      let partial: string | null = "";
      const readOutput = child.stdout.pipe(
        Stream.decodeText,
        Stream.concat(Stream.make("\n")),
        Stream.map((chunk) => {
          if (chunk.trim()) sawOutput = true;
          const lines: string[] = [];
          const parts = chunk.split("\n");
          for (const [index, part] of parts.entries()) {
            if (partial !== null)
              partial = partial.length + part.length <= 1_048_576 ? partial + part : null;
            if (index === parts.length - 1) break;
            if (partial?.trim()) lines.push(partial);
            partial = "";
          }
          return lines;
        }),
        Stream.flattenIterable,
        Stream.runForEach((line) => {
          const frame = Option.getOrUndefined(decodeEvent(line));
          if (!frame) invalid = true;
          if (!frame || invalid) return Effect.void;
          if (frame.type === "thread.started") {
            if (
              threadId ||
              !frame.thread_id ||
              !isThreadId(frame.thread_id) ||
              (input.threadId && frame.thread_id !== input.threadId)
            ) {
              invalid = true;
              return Effect.void;
            }
            threadId = frame.thread_id;
            return onEvent({ type: "thread", threadId });
          }
          if (frame.type === "error" || frame.type === "turn.failed") {
            const message =
              (typeof frame.error === "string" ? frame.error : frame.error?.message) ??
              frame.message ??
              "";
            if (frame.type === "turn.failed" && threadId) failure = diagnostic(message, true);
            else if (waitingForInput.test(message)) waiting = true;
            return Effect.void;
          }
          if (!threadId) {
            invalid = true;
            return Effect.void;
          }
          if (frame.type === "turn.started" && !started) {
            started = true;
            return Deferred.succeed(turnStarted, undefined).pipe(
              Effect.andThen(onEvent({ type: "started" })),
            );
          }
          if (frame.type === "turn.completed") completed = true;
          if (frame.type !== "item.completed" || !frame.item) return Effect.void;
          if (frame.item.type === "agent_message" && frame.item.text && textLeft > 0) {
            const text = frame.item.text.slice(0, Math.min(65_536, textLeft));
            textLeft -= text.length;
            return onEvent({ type: "message", text });
          }
          const label = activity(frame.item.type);
          if (label && activityCount++ < 100) return onEvent({ type: "activity", text: label });
          return Effect.void;
        }),
      );
      const [, , code] = yield* Effect.all(
        [
          readOutput,
          child.stderr.pipe(
            Stream.decodeText,
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stderr = (stderr + chunk).slice(-8192);
              }),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );

      if (invalid || (completed && failure)) return uncertain;
      if (completed && code === 0) return { status: "completed" } as const;
      if (failure) return failure;
      // Codex 0.177 emits no terminal JSONL for an interrupted turn. An exit after
      // SIGINT cannot distinguish a remote cancellation from a dropped connection.
      if (yield* Deferred.isDone(stop)) return uncertain;
      if (code !== 0 && input.imagePaths?.length && !started && !waiting) {
        // Only exec's own image budget check runs before opening the Cloud thread.
        if (
          !sawOutput &&
          /^(?:Error: )?Cloud image attachments exceed 4 MiB$/.test(stderr.trim())
        ) {
          return {
            status: "failed",
            message: "The images are too large for Codex Cloud. Send fewer or smaller images.",
          } as const;
        }
        if (stderr.includes("The Cloud message is empty, invalid, or too large.")) {
          return {
            status: "uncertain",
            message:
              "The message or images may be too large. Check the Codex Cloud thread before retrying with fewer or smaller images.",
          } as const;
        }
      }
      return waiting ? needsInput : diagnostic(stderr, false);
    },
    Effect.orElseSucceed(() => uncertain),
  );

  return CodexCloudCli.of({
    getCodexCloudCapability: Effect.fn("CodexCloudCli.getCodexCloudCapability")(function* (
      instance: Instance,
    ): Effect.fn.Return<Capability> {
      const result = yield* capability(instance);
      return result.available ? { available: true, binding: result.binding } : result;
    }),
    runCodexCloud: Effect.fn("CodexCloudCli.runCodexCloud")(function* (input: Run) {
      return yield* Effect.scoped(execute(input));
    }),
  });
});

export const layer = Layer.effect(CodexCloudCli, make);
