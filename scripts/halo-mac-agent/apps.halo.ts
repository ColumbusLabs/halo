// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export const HALO_MAC_APP_IDS = ["chatgpt", "antigravity", "claude", "halo"] as const;
export type HaloMacAppId = (typeof HALO_MAC_APP_IDS)[number];

export const HALO_MAC_APP_ACTIONS = ["open", "force-close"] as const;
export type HaloMacAppAction = (typeof HALO_MAC_APP_ACTIONS)[number];

export interface HaloMacAppDefinition {
  readonly id: HaloMacAppId;
  readonly name: string;
  readonly appPath: string;
  readonly bundleId: string;
}

export interface HaloMacAppStatus {
  readonly id: HaloMacAppId;
  readonly name: string;
  readonly installed: boolean;
  readonly running: boolean;
}

export interface HaloMacAppActionResult {
  readonly ok: boolean;
  readonly appId: HaloMacAppId;
  readonly action: HaloMacAppAction;
  readonly running: boolean;
  readonly message?: string;
}

// Keep in sync with HALO_MAC_APPS in packages/contracts/src/haloMacAgent.halo.ts
// (verified by macAgent.halo.test.ts). This module stays dependency-free so launchd can run
// the copied ~/.t3/halo-mac-agent files directly with Node.
export const HALO_MAC_APPS: readonly HaloMacAppDefinition[] = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    appPath: "/Applications/ChatGPT.app",
    bundleId: "com.openai.codex",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    appPath: "/Applications/Antigravity.app",
    bundleId: "com.google.antigravity",
  },
  {
    id: "claude",
    name: "Claude",
    appPath: "/Applications/Claude.app",
    bundleId: "com.anthropic.claudefordesktop",
  },
  {
    id: "halo",
    name: "Halo",
    appPath: "/Applications/Halo.app",
    bundleId: "com.columbuslabs.halo.desktop",
  },
];

const APP_BY_ID = new Map<HaloMacAppId, HaloMacAppDefinition>(
  HALO_MAC_APPS.map((app) => [app.id, app]),
);

export function isHaloMacAppId(value: unknown): value is HaloMacAppId {
  return typeof value === "string" && APP_BY_ID.has(value as HaloMacAppId);
}

export function isHaloMacAppAction(value: unknown): value is HaloMacAppAction {
  return value === "open" || value === "force-close";
}

export function getHaloMacAppDefinition(appId: HaloMacAppId): HaloMacAppDefinition {
  const def = APP_BY_ID.get(appId);
  if (!def) {
    throw new Error(`Unsupported Mac app id: ${String(appId)}`);
  }
  return def;
}

export function parseRunningAppPidsMap(raw: string): ReadonlyMap<string, readonly number[]> | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return null;
    const map = new Map<string, readonly number[]>();
    for (const [bundleId, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const pids = value.filter(
        (pid): pid is number => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0,
      );
      map.set(bundleId, pids);
    }
    return map;
  } catch {
    return null;
  }
}

/**
 * Parses `/usr/bin/lsappinfo info -only bundleid -only pid -only ApplicationType -all` output.
 * LaunchServices only registers real macOS app bundles (excluding `ELECTRON_RUN_AS_NODE` helpers).
 */
export function parseLsappinfoPidsMap(
  raw: string,
  bundleIds: readonly string[],
): ReadonlyMap<string, readonly number[]> | null {
  if (!raw.includes("ASN:")) return null;
  const wanted = new Set(bundleIds);
  const pidsByBundle = new Map<string, number[]>(bundleIds.map((id) => [id, []]));
  const blocks = raw.split(/(?=^[^\n]*\bASN:)/mu);
  for (const block of blocks) {
    const bundleMatch = /^\s*bundleID="([^"]+)"/mu.exec(block);
    const bundleId = bundleMatch?.[1];
    if (!bundleId || !wanted.has(bundleId)) continue;
    const pidMatch = /\bpid\s*=\s*(\d+)\b/u.exec(block);
    if (!pidMatch?.[1]) continue;
    const pid = Number(pidMatch[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const list = pidsByBundle.get(bundleId)!;
    if (!list.includes(pid)) list.push(pid);
  }
  return pidsByBundle;
}

async function queryRunningPidsViaLsappinfo(
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, readonly number[]>> {
  const { stdout } = await execFile(
    "/usr/bin/lsappinfo",
    ["info", "-only", "bundleid", "-only", "pid", "-only", "ApplicationType", "-all"],
    { timeout: 3_000 },
  );
  const parsed = parseLsappinfoPidsMap(stdout, bundleIds);
  if (!parsed) {
    throw new Error("Could not parse lsappinfo running macOS application list.");
  }
  return parsed;
}

async function queryRunningPidsViaOsascript(
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, readonly number[]>> {
  const script = [
    'ObjC.import("AppKit");',
    `const ids = ${JSON.stringify(bundleIds)};`,
    "const out = {};",
    "for (const id of ids) {",
    "  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);",
    "  const pids = [];",
    "  for (let i = 0; i < apps.count; i++) {",
    "    const app = apps.objectAtIndex(i);",
    "    if (!app.terminated) { pids.push(Number(app.processIdentifier)); }",
    "  }",
    "  out[id] = pids;",
    "}",
    "JSON.stringify(out);",
  ].join("\n");
  const { stdout } = await execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
    timeout: 5_000,
  });
  const parsed = parseRunningAppPidsMap(stdout);
  if (!parsed) {
    throw new Error("Could not parse running macOS application list.");
  }
  return parsed;
}

/**
 * Queries LaunchServices via `lsappinfo` (fast, zero AppKit/JSC startup) with an
 * `NSRunningApplication` JXA fallback so only actual GUI app instances count as running
 * (excluding ELECTRON_RUN_AS_NODE helper daemons such as agent-device or expo-device-hub).
 */
async function queryRunningPidsByBundleId(
  bundleIds: readonly string[],
): Promise<ReadonlyMap<string, readonly number[]>> {
  try {
    return await queryRunningPidsViaLsappinfo(bundleIds);
  } catch {
    return await queryRunningPidsViaOsascript(bundleIds);
  }
}

export async function inspectMacApps(
  deps: {
    readonly existsSync?: (path: string) => boolean;
    readonly queryRunningPids?: (
      bundleIds: readonly string[],
    ) => Promise<ReadonlyMap<string, readonly number[]>>;
  } = {},
): Promise<readonly HaloMacAppStatus[]> {
  const existsSync = deps.existsSync ?? NodeFS.existsSync;
  const query = deps.queryRunningPids ?? queryRunningPidsByBundleId;
  const pidsByBundle = await query(HALO_MAC_APPS.map((app) => app.bundleId)).catch(
    () => new Map<string, readonly number[]>(),
  );
  return HALO_MAC_APPS.map((app) => ({
    id: app.id,
    name: app.name,
    installed: existsSync(app.appPath),
    running: (pidsByBundle.get(app.bundleId)?.length ?? 0) > 0,
  }));
}

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function forceTerminateByBundleId(bundleId: string): Promise<readonly number[]> {
  const script = [
    'ObjC.import("AppKit");',
    `const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(${JSON.stringify(bundleId)});`,
    "const pids = [];",
    "for (let i = 0; i < apps.count; i++) {",
    "  const app = apps.objectAtIndex(i);",
    "  pids.push(Number(app.processIdentifier));",
    "  // In JXA, zero-argument ObjC methods invoke via property access; calling () throws.",
    "  app.forceTerminate;",
    "}",
    "JSON.stringify(pids);",
  ].join("\n");
  const { stdout } = await execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
    timeout: 5_000,
  });
  try {
    const parsed = JSON.parse(stdout) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (pid): pid is number => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0,
        )
      : [];
  } catch {
    return [];
  }
}

export async function runMacAppAction(
  appId: HaloMacAppId,
  action: HaloMacAppAction,
): Promise<HaloMacAppActionResult> {
  const app = getHaloMacAppDefinition(appId);
  const installed = NodeFS.existsSync(app.appPath);

  if (action === "open") {
    try {
      if (installed) {
        await execFile("/usr/bin/open", [app.appPath], { timeout: 10_000 });
      } else {
        await execFile("/usr/bin/open", ["-b", app.bundleId], { timeout: 10_000 });
      }
      await waitMs(400);
      const pids = (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
      return {
        ok: true,
        appId,
        action,
        running: pids.length > 0,
      };
    } catch (error) {
      return {
        ok: false,
        appId,
        action,
        running: false,
        message: error instanceof Error ? error.message : `Failed to open ${app.name}.`,
      };
    }
  }

  // Force close: invoke NSRunningApplication.forceTerminate on matching GUI bundle instances,
  // then SIGKILL only those exact GUI bundle PIDs if any remain alive.
  try {
    const targetedPids = await forceTerminateByBundleId(app.bundleId);
    await waitMs(250);
    const remainingPids =
      (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
    if (remainingPids.length === 0) {
      return {
        ok: true,
        appId,
        action,
        running: false,
      };
    }
    for (const pid of remainingPids) {
      if (pid === process.pid) continue;
      if (targetedPids.length > 0 && !targetedPids.includes(pid)) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited or not permitted.
      }
    }
    await waitMs(250);
    const finalPids = (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
    const stillRunning = finalPids.length > 0;
    return {
      ok: !stillRunning,
      appId,
      action,
      running: stillRunning,
      ...(stillRunning ? { message: `${app.name} is still running.` } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      appId,
      action,
      running: true,
      message: error instanceof Error ? error.message : `Failed to force close ${app.name}.`,
    };
  }
}
