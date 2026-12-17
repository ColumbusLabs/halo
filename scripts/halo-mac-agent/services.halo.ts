// oxlint-disable effecttsgo/node-builtin-import -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { resolveHaloHomeDir } from "./config.halo.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const HALO_PUSH_LAUNCHD_LABEL = "com.columbuslabs.halo-push";
const HALO_PUSH_PLIST_FILE = `${HALO_PUSH_LAUNCHD_LABEL}.plist`;
const HALO_PUSH_LOG_FILE = "halo-push.log";
const HALO_PUSH_SYNC_MESSAGE = "Notification watcher synchronized";
const LAUNCHCTL_TIMEOUT_MS = 3_000;
const MAX_LOG_TAIL_BYTES = 64 * 1024;
const MAX_LOG_LINE_LENGTH = 200;
const BUNDLE_COMMIT_LENGTH = 12;
const DEFAULT_SERVICES_TTL_MS = 15_000;

export interface HaloMacPushWatcherStatus {
  readonly installed: boolean;
  readonly running: boolean;
  readonly pid: number | null;
  readonly lastExitCode: number | null;
  readonly lastSynchronizedAt: number | null;
  readonly lastLogLine: string | null;
  readonly lastLogAt: number | null;
  readonly bundleCommit: string | null;
}

export interface HaloMacServices {
  readonly agentVersion?: number;
  readonly pushWatcher: HaloMacPushWatcherStatus;
}

export interface LaunchctlPrintSummary {
  readonly running: boolean;
  readonly pid: number | null;
  readonly lastExitCode: number | null;
}

export interface PushLogSummary {
  readonly lastSynchronizedAt: number | null;
  readonly lastLogLine: string | null;
  readonly lastLogAt: number | null;
}

export interface ReadPushWatcherStatusOptions {
  readonly homeDir?: string;
  readonly t3Home?: string;
  readonly uid?: number;
  readonly exec?: (
    file: string,
    args: readonly string[],
    options: { readonly timeout: number },
  ) => Promise<{ readonly stdout: string }>;
}

export interface CreateServicesSamplerOptions {
  readonly ttlMs?: number;
  readonly agentVersion?: number;
  readonly read?: () => Promise<HaloMacPushWatcherStatus>;
  readonly now?: () => number;
}

export function parseLaunchctlPrint(text: string): LaunchctlPrintSummary {
  const stateMatch = /^\s*state\s*=\s*(.+?)\s*$/mu.exec(text);
  const running = stateMatch?.[1] === "running";

  const pidMatch = /^\s*pid\s*=\s*(\d+)\s*$/mu.exec(text);
  const parsedPid = pidMatch?.[1] !== undefined ? Number(pidMatch[1]) : null;
  const pid =
    parsedPid !== null && Number.isSafeInteger(parsedPid) && parsedPid >= 0 ? parsedPid : null;

  const exitMatch = /^\s*last exit code\s*=\s*(-?\d+)\s*$/mu.exec(text);
  const parsedExit = exitMatch?.[1] !== undefined ? Number(exitMatch[1]) : null;
  const lastExitCode = parsedExit !== null && Number.isSafeInteger(parsedExit) ? parsedExit : null;

  return { running, pid, lastExitCode };
}

export function summarizePushLog(text: string): PushLogSummary {
  let lastSynchronizedAt: number | null = null;
  let lastLogLine: string | null = null;
  let lastLogAt: number | null = null;

  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;

    const match = /^(\S+Z)\s+(.*)$/u.exec(trimmed);
    if (!match?.[1] || match[2] === undefined) continue;

    const ms = Date.parse(match[1]);
    if (!Number.isFinite(ms) || ms < 0) continue;

    const message = match[2];
    if (message === HALO_PUSH_SYNC_MESSAGE) {
      lastSynchronizedAt = ms;
    }
    lastLogAt = ms;
    lastLogLine =
      message.length > MAX_LOG_LINE_LENGTH ? message.slice(0, MAX_LOG_LINE_LENGTH) : message;
  }

  return { lastSynchronizedAt, lastLogLine, lastLogAt };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await NodeFSP.access(path);
    return true;
  } catch {
    return false;
  }
}

async function readLogTail(logPath: string): Promise<string> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(logPath, "r");
    const stats = await handle.stat();
    const size = stats.size;
    if (size <= 0) return "";
    const length = Math.min(size, MAX_LOG_TAIL_BYTES);
    const start = Math.max(0, size - length);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    if (start > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline !== -1) {
        return text.slice(firstNewline + 1);
      }
    }
    return text;
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readBundleCommit(buildJsonPath: string): Promise<string | null> {
  try {
    const raw = await NodeFSP.readFile(buildJsonPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const commit = (parsed as Record<string, unknown>).commit;
    if (typeof commit !== "string") return null;
    const trimmed = commit.trim();
    return trimmed.length > 0 ? trimmed.slice(0, BUNDLE_COMMIT_LENGTH) : null;
  } catch {
    return null;
  }
}

export async function readPushWatcherStatus(
  options?: ReadPushWatcherStatusOptions,
): Promise<HaloMacPushWatcherStatus> {
  try {
    const homeDir = options?.homeDir ?? (process.env.HOME?.trim() || NodeOS.homedir());
    const t3Home =
      options?.t3Home ??
      (options?.homeDir !== undefined
        ? NodePath.join(options.homeDir, ".t3")
        : resolveHaloHomeDir());
    const uid = options?.uid ?? process.getuid?.();
    const exec =
      options?.exec ??
      ((file: string, args: readonly string[], execOptions: { readonly timeout: number }) =>
        execFile(file, args, execOptions));

    const plistPath = NodePath.join(homeDir, "Library", "LaunchAgents", HALO_PUSH_PLIST_FILE);
    const logPath = NodePath.join(homeDir, "Library", "Logs", HALO_PUSH_LOG_FILE);
    const buildJsonPath = NodePath.join(t3Home, "halo-push", "build.json");

    const installed = await fileExists(plistPath);

    const launchctlPromise: Promise<LaunchctlPrintSummary> =
      installed && uid !== undefined
        ? exec("/bin/launchctl", ["print", `gui/${uid}/${HALO_PUSH_LAUNCHD_LABEL}`], {
            timeout: LAUNCHCTL_TIMEOUT_MS,
          })
            .then(({ stdout }) => parseLaunchctlPrint(stdout))
            .catch(() => ({ running: false, pid: null, lastExitCode: null }))
        : Promise.resolve({ running: false, pid: null, lastExitCode: null });

    const [launchctl, logText, bundleCommit] = await Promise.all([
      launchctlPromise,
      readLogTail(logPath),
      readBundleCommit(buildJsonPath),
    ]);

    const logSummary = summarizePushLog(logText);

    return {
      installed,
      running: launchctl.running,
      pid: launchctl.pid,
      lastExitCode: launchctl.lastExitCode,
      lastSynchronizedAt: logSummary.lastSynchronizedAt,
      lastLogLine: logSummary.lastLogLine,
      lastLogAt: logSummary.lastLogAt,
      bundleCommit,
    };
  } catch {
    return {
      installed: false,
      running: false,
      pid: null,
      lastExitCode: null,
      lastSynchronizedAt: null,
      lastLogLine: null,
      lastLogAt: null,
      bundleCommit: null,
    };
  }
}

export function createServicesSampler(
  options: CreateServicesSamplerOptions = {},
): () => Promise<HaloMacServices> {
  const ttlMs = options.ttlMs ?? DEFAULT_SERVICES_TTL_MS;
  const agentVersion = options.agentVersion;
  const read = options.read ?? readPushWatcherStatus;
  const now = options.now ?? Date.now;

  let cached: { readonly value: HaloMacServices; readonly expiresAt: number } | null = null;
  let inFlight: Promise<HaloMacServices> | null = null;

  return async function sampleServices(): Promise<HaloMacServices> {
    const currentNow = now();
    if (cached !== null && currentNow < cached.expiresAt) {
      return cached.value;
    }
    if (inFlight !== null) {
      return inFlight;
    }

    const request = read().then((pushWatcher) => {
      const value: HaloMacServices = {
        ...(agentVersion !== undefined ? { agentVersion } : {}),
        pushWatcher,
      };
      cached = { value, expiresAt: now() + ttlMs };
      return value;
    });

    inFlight = request;
    try {
      return await request;
    } finally {
      if (inFlight === request) {
        inFlight = null;
      }
    }
  };
}
