import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

export const HALO_MAC_APP_IDS = ["chatgpt", "antigravity", "claude", "halo"] as const;
export const HaloMacAppId = Schema.Literals(HALO_MAC_APP_IDS);
export type HaloMacAppId = typeof HaloMacAppId.Type;

export interface HaloMacAppSpec {
  readonly id: HaloMacAppId;
  readonly name: string;
  readonly appPath: string;
  readonly bundleId: string;
}

export const HALO_MAC_APPS: readonly HaloMacAppSpec[] = [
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

const HALO_MAC_APP_ACTIONS = ["open", "force-close"] as const;
export const HaloMacAppAction = Schema.Literals(HALO_MAC_APP_ACTIONS);
export type HaloMacAppAction = typeof HaloMacAppAction.Type;

export const HaloMacMemoryPressure = Schema.Literals(["normal", "warning", "critical", "unknown"]);
export type HaloMacMemoryPressure = typeof HaloMacMemoryPressure.Type;

export const HaloMacAppStatus = Schema.Struct({
  id: HaloMacAppId,
  name: Schema.String,
  installed: Schema.Boolean,
  running: Schema.Boolean,
});
export type HaloMacAppStatus = typeof HaloMacAppStatus.Type;

export const HaloMacPushWatcherStatus = Schema.Struct({
  installed: Schema.Boolean,
  running: Schema.Boolean,
  pid: Schema.NullOr(NonNegativeInt),
  lastExitCode: Schema.NullOr(Schema.Int),
  lastSynchronizedAt: Schema.NullOr(NonNegativeInt),
  lastLogLine: Schema.NullOr(Schema.String),
  lastLogAt: Schema.NullOr(NonNegativeInt),
  bundleCommit: Schema.NullOr(Schema.String),
});
export type HaloMacPushWatcherStatus = typeof HaloMacPushWatcherStatus.Type;

export const HaloMacServices = Schema.Struct({
  agentVersion: Schema.optionalKey(NonNegativeInt),
  pushWatcher: HaloMacPushWatcherStatus,
});
export type HaloMacServices = typeof HaloMacServices.Type;

export const HaloMacStatus = Schema.Struct({
  hostname: Schema.String,
  sampledAt: NonNegativeInt,
  uptimeSeconds: NonNegativeInt,
  cpuUtilization: Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  cpuCount: NonNegativeInt,
  totalMemoryBytes: NonNegativeInt,
  availableMemoryBytes: NonNegativeInt,
  usedMemoryBytes: NonNegativeInt,
  memoryPressure: HaloMacMemoryPressure,
  diskFreeBytes: Schema.NullOr(NonNegativeInt),
  diskTotalBytes: Schema.NullOr(NonNegativeInt),
  apps: Schema.Array(HaloMacAppStatus),
  services: Schema.optionalKey(HaloMacServices),
});
export type HaloMacStatus = typeof HaloMacStatus.Type;

export const HALO_MAC_AGENT_VERSION = 3;

export const HaloMacAgentConfig = Schema.Struct({
  supported: Schema.Boolean,
  installed: Schema.Boolean,
  baseUrl: Schema.optionalKey(Schema.String),
  token: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  mountPath: Schema.optionalKey(Schema.String),
  agentVersion: Schema.optionalKey(Schema.Number),
  latestAgentVersion: Schema.optionalKey(Schema.Number),
});
export type HaloMacAgentConfig = typeof HaloMacAgentConfig.Type;

export const HaloMacAppActionInput = Schema.Struct({
  appId: HaloMacAppId,
  action: HaloMacAppAction,
});
export type HaloMacAppActionInput = typeof HaloMacAppActionInput.Type;

export const HaloMacAppActionResult = Schema.Struct({
  ok: Schema.Boolean,
  appId: HaloMacAppId,
  action: HaloMacAppAction,
  running: Schema.Boolean,
  message: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(HaloMacStatus),
});
export type HaloMacAppActionResult = typeof HaloMacAppActionResult.Type;
