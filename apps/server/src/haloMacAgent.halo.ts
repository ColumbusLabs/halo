// oxlint-disable effecttsgo/node-builtin-import -- Reads agent config and host OS metadata with Node APIs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  HALO_MAC_AGENT_VERSION,
  HALO_MAC_APPS,
  type HaloMacAgentConfig,
  type HaloMacAppAction,
  type HaloMacAppActionResult,
  type HaloMacAppId,
  type HaloMacAppSpec,
  type HaloMacStatus,
} from "@t3tools/contracts/haloMacAgent.halo";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { inspectMacApps, runMacAppAction } from "../../../scripts/halo-mac-agent/apps.halo.ts";
import { readDarwinMemoryPressure } from "../../../scripts/halo-mac-agent/metrics.halo.ts";
import { createServicesSampler } from "../../../scripts/halo-mac-agent/services.halo.ts";

const APP_BY_ID = new Map<HaloMacAppId, HaloMacAppSpec>(HALO_MAC_APPS.map((app) => [app.id, app]));
const sampleHostServices = createServicesSampler();

let inFlightHostProbe: Promise<
  readonly [
    Awaited<ReturnType<typeof readDarwinMemoryPressure>>,
    Awaited<ReturnType<typeof inspectMacApps>>,
    Awaited<ReturnType<typeof sampleHostServices>>,
  ]
> | null = null;

function readHostProbeCoalesced() {
  if (inFlightHostProbe !== null) return inFlightHostProbe;
  const request = Promise.all([readDarwinMemoryPressure(), inspectMacApps(), sampleHostServices()]);
  inFlightHostProbe = request;
  const clear = () => {
    if (inFlightHostProbe === request) {
      inFlightHostProbe = null;
    }
  };
  void request.then(clear, clear);
  return request;
}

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
    const agentVersion =
      typeof parsed.agentVersion === "number" &&
      Number.isInteger(parsed.agentVersion) &&
      parsed.agentVersion > 0
        ? parsed.agentVersion
        : 1;
    return {
      supported: true,
      installed: true,
      token: parsed.token.trim(),
      ...(baseUrl ? { baseUrl } : {}),
      ...(label ? { label } : {}),
      ...(mountPath ? { mountPath } : {}),
      agentVersion,
      latestAgentVersion: HALO_MAC_AGENT_VERSION,
    };
  } catch {
    return null;
  }
}

async function readStoredHaloMacAgentConfig(baseDir: string): Promise<HaloMacAgentConfig> {
  const configPath = NodePath.join(baseDir, "halo-mac-agent.json");
  try {
    const raw = await NodeFSP.readFile(configPath, "utf8");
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
  return yield* Effect.promise(() => readStoredHaloMacAgentConfig(baseDir));
});

export const readHaloMacStatusFromHost = Effect.fn("HaloMacAgent.readStatus")(function* (
  readHostResources: Effect.Effect<HostResourcesSnapshot>,
  platform?: NodeJS.Platform,
): Effect.fn.Return<HaloMacStatus | null> {
  const resolvedPlatform = platform ?? (yield* HostProcess.Platform);
  if (resolvedPlatform !== "darwin") {
    return null;
  }
  const [snapshot, [memoryPressure, apps, services]] = yield* Effect.all(
    [readHostResources, Effect.promise(() => readHostProbeCoalesced())],
    { concurrency: "unbounded" },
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
    services,
  };
});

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

  const outcome = yield* Effect.promise(() => runMacAppAction(input.appId, input.action));

  // An older poll may already have inspected the apps before this action.
  inFlightHostProbe = null;
  const status = yield* readHaloMacStatusFromHost(readHostResources, resolvedPlatform);
  return {
    ...outcome,
    ...(status ? { status } : {}),
  };
});
