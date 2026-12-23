import { HALO_MAC_AGENT_VERSION } from "@t3tools/contracts/haloMacAgent.halo";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("halo-mac-agent-update");

const HALO_MAC_AGENT_PLIST_FILE = "com.columbuslabs.halo.mac-agent.plist";
const INSTALL_TIMEOUT = Duration.seconds(60);
const OUTPUT_TAIL_MAX_CHARS = 1_000;

export interface ShouldUpdateMacAgentInput {
  readonly platform: NodeJS.Platform | string;
  readonly isPackaged: boolean;
  readonly configExists: boolean;
  readonly installedVersion?: number | undefined;
  readonly bundledVersion: number;
  readonly nodePath?: string | null | undefined;
  readonly nodeExists: boolean;
}

export function shouldUpdateMacAgent(input: ShouldUpdateMacAgentInput): boolean {
  if (input.platform !== "darwin") return false;
  if (!input.isPackaged) return false;
  if (!input.configExists) return false;
  if ((input.installedVersion ?? 1) >= input.bundledVersion) return false;
  if (!input.nodePath || input.nodePath.trim().length === 0) return false;
  if (!input.nodeExists) return false;
  return true;
}

// Mirrors extractPlistNodePath in scripts/halo-mac-agent/cli.halo.ts without pulling the
// standalone CLI module into Electron's CJS main bundle.
function extractPlistNodePath(plistXml: string): string | null {
  const match = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/u.exec(
    plistXml,
  );
  return match?.[1] ?? null;
}

function parseInstalledAgentVersion(raw: string): number | undefined {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.agentVersion === "number" &&
      Number.isInteger(parsed.agentVersion) &&
      parsed.agentVersion > 0
    ) {
      return parsed.agentVersion;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function tailOutput(stdout: string, stderr: string, maxChars = OUTPUT_TAIL_MAX_CHARS): string {
  const combined = [stdout.trim(), stderr.trim()].filter((part) => part.length > 0).join("\n");
  if (combined.length <= maxChars) return combined;
  return combined.slice(-maxChars);
}

export const haloUpdateMacAgent = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (environment.platform !== "darwin" || !environment.isPackaged) {
    return;
  }

  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = environment.path;

  const configPath = path.join(environment.baseDir, "halo-mac-agent.json");
  const rawConfig = yield* fs.readFileString(configPath).pipe(Effect.option);
  if (Option.isNone(rawConfig)) {
    return;
  }

  const installedVersion = parseInstalledAgentVersion(rawConfig.value);
  const plistPath = path.join(
    environment.homeDirectory,
    "Library",
    "LaunchAgents",
    HALO_MAC_AGENT_PLIST_FILE,
  );
  const plistXml = yield* fs.readFileString(plistPath).pipe(Effect.option);
  const nodePath = Option.isSome(plistXml) ? extractPlistNodePath(plistXml.value) : null;
  const nodeExists = nodePath
    ? yield* fs.exists(nodePath).pipe(Effect.orElseSucceed(() => false))
    : false;

  if (
    !shouldUpdateMacAgent({
      platform: environment.platform,
      isPackaged: environment.isPackaged,
      configExists: true,
      installedVersion,
      bundledVersion: HALO_MAC_AGENT_VERSION,
      nodePath,
      nodeExists,
    }) ||
    !nodePath
  ) {
    return;
  }

  const cliPath = path.join(environment.resourcesPath, "halo-mac-agent", "cli.halo.ts");
  const cliExists = yield* fs.exists(cliPath).pipe(Effect.orElseSucceed(() => false));
  if (!cliExists) {
    yield* logWarning("bundled Halo Mac agent CLI not found; skipping update", { cliPath });
    return;
  }

  const command = ChildProcess.make(nodePath, [cliPath, "install"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { T3CODE_HOME: environment.baseDir },
    extendEnv: true,
    forceKillAfter: "2 seconds",
  });

  const outcome = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode };
    }),
  ).pipe(Effect.timeoutOption(INSTALL_TIMEOUT));

  if (Option.isNone(outcome)) {
    yield* logWarning("timed out updating Halo Mac agent", {
      fromVersion: installedVersion ?? 1,
      toVersion: HALO_MAC_AGENT_VERSION,
      nodePath,
      cliPath,
    });
    return;
  }

  const outputTail = tailOutput(outcome.value.stdout, outcome.value.stderr);
  if (outcome.value.exitCode === 0) {
    yield* logInfo("updated Halo Mac agent", {
      fromVersion: installedVersion ?? 1,
      toVersion: HALO_MAC_AGENT_VERSION,
      outputTail,
    });
    return;
  }

  yield* logWarning("failed to update Halo Mac agent", {
    fromVersion: installedVersion ?? 1,
    toVersion: HALO_MAC_AGENT_VERSION,
    exitCode: outcome.value.exitCode,
    outputTail,
  });
}).pipe(
  Effect.catchCause((cause) =>
    logWarning("unexpected error while updating Halo Mac agent", {
      cause: Cause.pretty(cause),
    }),
  ),
  Effect.withSpan("desktop.halo.updateMacAgent"),
);
