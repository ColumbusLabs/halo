// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs macOS tools (open, osascript) directly and waits between app-control polls.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  HALO_MAC_APPS,
  type HaloMacAgentConfig,
  type HaloMacAppAction,
  type HaloMacAppActionResult,
  type HaloMacAppId,
  type HaloMacAppSpec,
  type HaloMacAppStatus,
  type HaloMacMemoryPressure,
  type HaloMacStatus,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const APP_BY_ID = new Map<HaloMacAppId, HaloMacAppSpec>(HALO_MAC_APPS.map((app) => [app.id, app]));

export function parseStoredHaloMacAgentConfig(raw: string): HaloMacAgentConfig | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.token !== "string" ||
      parsed.token.trim().length < 16
    ) {
      return null;
    }
    const baseUrl =
      typeof parsed.tailscaleUrl === "string" && parsed.tailscaleUrl.trim().length > 0
        ? parsed.tailscaleUrl.trim().replace(/\/+$/u, "")
        : undefined;
    const label =
      typeof parsed.label === "string" && parsed.label.trim().length > 0
        ? parsed.label.trim()
        : undefined;
    const mountPath =
      typeof parsed.mountPath === "string" && parsed.mountPath.startsWith("/")
        ? parsed.mountPath.replace(/\/+$/u, "")
        : undefined;
    return {
      supported: true,
      installed: true,
      token: parsed.token.trim(),
      ...(baseUrl ? { baseUrl } : {}),
      ...(label ? { label } : {}),
      ...(mountPath ? { mountPath } : {}),
    };
  } catch {
    return null;
  }
}

function readStoredHaloMacAgentConfigSync(baseDir: string): HaloMacAgentConfig {
  const configPath = NodePath.join(baseDir, "halo-mac-agent.json");
  try {
    const raw = NodeFS.readFileSync(configPath, "utf8");
    return parseStoredHaloMacAgentConfig(raw) ?? { supported: true, installed: false };
  } catch {
    return { supported: true, installed: false };
  }
}

export const readHaloMacAgentConfig = Effect.fn("HaloMacAgent.readConfig")(function* (
  baseDir: string,
  platform?: NodeJS.Platform,
): Effect.fn.Return<HaloMacAgentConfig> {
  const resolvedPlatform = platform ?? (yield* HostProcess.Platform);
  if (resolvedPlatform !== "darwin") {
    return { supported: false, installed: false };
  }
  return readStoredHaloMacAgentConfigSync(baseDir);
});

async function queryRunningPidsByBundleId(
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
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  const map = new Map<string, readonly number[]>();
  for (const [bundleId, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) continue;
    map.set(
      bundleId,
      value.filter(
        (pid): pid is number => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0,
      ),
    );
  }
  return map;
}

async function inspectApps(): Promise<readonly HaloMacAppStatus[]> {
  const pidsByBundle = await queryRunningPidsByBundleId(
    HALO_MAC_APPS.map((app) => app.bundleId),
  ).catch(() => new Map<string, readonly number[]>());
  return HALO_MAC_APPS.map((app) => ({
    id: app.id,
    name: app.name,
    installed: NodeFS.existsSync(app.appPath),
    running: (pidsByBundle.get(app.bundleId)?.length ?? 0) > 0,
  }));
}

async function readMemoryPressure(): Promise<HaloMacMemoryPressure> {
  try {
    const { stdout } = await execFile(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: 3_000 },
    );
    const level = Number(stdout.trim());
    if (level === 1) return "normal";
    if (level === 2) return "warning";
    if (level >= 4) return "critical";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export const readHaloMacStatusFromHost = Effect.fn("HaloMacAgent.readStatus")(function* (
  readHostResources: Effect.Effect<HostResourcesSnapshot>,
  platform?: NodeJS.Platform,
): Effect.fn.Return<HaloMacStatus | null> {
  const resolvedPlatform = platform ?? (yield* HostProcess.Platform);
  if (resolvedPlatform !== "darwin") {
    return null;
  }
  const snapshot = yield* readHostResources;
  const [memoryPressure, apps] = yield* Effect.promise(() =>
    Promise.all([readMemoryPressure(), inspectApps()]),
  );
  const available = Math.min(snapshot.totalMemoryBytes, Math.max(0, snapshot.availableMemoryBytes));
  const used = Math.max(0, snapshot.totalMemoryBytes - available);
  return {
    hostname: NodeOS.hostname(),
    sampledAt: snapshot.sampledAt,
    uptimeSeconds: Math.floor(NodeOS.uptime()),
    cpuUtilization: snapshot.cpuUtilization,
    cpuCount: snapshot.cpuCount,
    totalMemoryBytes: snapshot.totalMemoryBytes,
    availableMemoryBytes: available,
    usedMemoryBytes: used,
    memoryPressure,
    diskFreeBytes: snapshot.diskFreeBytes ?? null,
    diskTotalBytes: snapshot.diskTotalBytes ?? null,
    apps: [...apps],
  };
});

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
  const parsed = JSON.parse(stdout) as unknown;
  return Array.isArray(parsed)
    ? parsed.filter(
        (pid): pid is number => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0,
      )
    : [];
}

export const runHaloMacAppActionOnHost = Effect.fn("HaloMacAgent.runAppAction")(function* (
  input: { readonly appId: HaloMacAppId; readonly action: HaloMacAppAction },
  readHostResources: Effect.Effect<HostResourcesSnapshot>,
  platform?: NodeJS.Platform,
): Effect.fn.Return<HaloMacAppActionResult> {
  const resolvedPlatform = platform ?? (yield* HostProcess.Platform);
  if (resolvedPlatform !== "darwin") {
    return {
      ok: false,
      appId: input.appId,
      action: input.action,
      running: false,
      message: "Mac app controls are only supported on macOS.",
    };
  }
  const app = APP_BY_ID.get(input.appId);
  if (!app) {
    return {
      ok: false,
      appId: input.appId,
      action: input.action,
      running: false,
      message: "Unsupported Mac app.",
    };
  }

  // Force-closing Halo via its own embedded server would drop the server mid-response and leave
  // the user unable to reopen Halo; require the standalone Tailscale Mac agent for that action.
  if (input.appId === "halo" && input.action === "force-close") {
    return {
      ok: false,
      appId: input.appId,
      action: input.action,
      running: true,
      message:
        "Install the standalone Tailscale Mac agent to force close Halo safely and reopen it later.",
    };
  }

  const outcome = yield* Effect.promise(
    async (): Promise<Omit<HaloMacAppActionResult, "status">> => {
      if (input.action === "open") {
        try {
          if (NodeFS.existsSync(app.appPath)) {
            await execFile("/usr/bin/open", [app.appPath], { timeout: 10_000 });
          } else {
            await execFile("/usr/bin/open", ["-b", app.bundleId], { timeout: 10_000 });
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
          const pids = (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
          return { ok: true, appId: input.appId, action: input.action, running: pids.length > 0 };
        } catch (error) {
          return {
            ok: false,
            appId: input.appId,
            action: input.action,
            running: false,
            message: error instanceof Error ? error.message : `Failed to open ${app.name}.`,
          };
        }
      }

      try {
        const targetedPids = await forceTerminateByBundleId(app.bundleId);
        await new Promise((resolve) => setTimeout(resolve, 250));
        const remaining =
          (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
        for (const pid of remaining) {
          if (pid === process.pid) continue;
          if (targetedPids.length > 0 && !targetedPids.includes(pid)) continue;
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already exited.
          }
        }
        if (remaining.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const finalPids =
          (await queryRunningPidsByBundleId([app.bundleId])).get(app.bundleId) ?? [];
        const stillRunning = finalPids.length > 0;
        return {
          ok: !stillRunning,
          appId: input.appId,
          action: input.action,
          running: stillRunning,
          ...(stillRunning ? { message: `${app.name} is still running.` } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          appId: input.appId,
          action: input.action,
          running: true,
          message: error instanceof Error ? error.message : `Failed to force close ${app.name}.`,
        };
      }
    },
  );

  const status = yield* readHaloMacStatusFromHost(readHostResources, resolvedPlatform);
  return {
    ...outcome,
    ...(status ? { status } : {}),
  };
});
