// oxlint-disable effecttsgo/node-builtin-import -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const HALO_MAC_AGENT_VERSION = 2;
export const HALO_MAC_AGENT_DEFAULT_PORT = 3779;
export const HALO_MAC_AGENT_MOUNT_PATH = "/_halo-mac";
export const HALO_MAC_AGENT_LAUNCHD_LABEL = "com.columbuslabs.halo.mac-agent";
export const HALO_MAC_AGENT_PLIST_FILE = `${HALO_MAC_AGENT_LAUNCHD_LABEL}.plist`;

export interface HaloMacAgentStoredConfig {
  readonly version: 1;
  readonly agentVersion?: number;
  readonly port: number;
  readonly token: string;
  readonly mountPath: string;
  readonly tailscaleUrl?: string;
  readonly label?: string;
}

export function resolveHaloHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.T3CODE_HOME?.trim();
  if (custom) return NodePath.resolve(custom);
  return NodePath.join(env.HOME?.trim() || NodeOS.homedir(), ".t3");
}

export function resolveMacAgentConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return NodePath.join(resolveHaloHomeDir(env), "halo-mac-agent.json");
}

export function resolveMacAgentInstallDir(env: NodeJS.ProcessEnv = process.env): string {
  return NodePath.join(resolveHaloHomeDir(env), "halo-mac-agent");
}

export function resolveMacAgentPlistPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME?.trim() || NodeOS.homedir();
  return NodePath.join(home, "Library", "LaunchAgents", HALO_MAC_AGENT_PLIST_FILE);
}

export function resolveMacAgentLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME?.trim() || NodeOS.homedir();
  return NodePath.join(home, "Library", "Logs", "halo-mac-agent.log");
}

export function generateMacAgentToken(): string {
  return NodeCrypto.randomBytes(32).toString("base64url");
}

export function parseMacAgentConfig(raw: string): HaloMacAgentStoredConfig | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.token !== "string" ||
      parsed.token.trim().length < 16 ||
      typeof parsed.port !== "number" ||
      !Number.isInteger(parsed.port) ||
      parsed.port < 1024 ||
      parsed.port > 65535
    ) {
      return null;
    }
    const mountPath =
      typeof parsed.mountPath === "string" && parsed.mountPath.startsWith("/")
        ? parsed.mountPath.replace(/\/+$/u, "") || HALO_MAC_AGENT_MOUNT_PATH
        : HALO_MAC_AGENT_MOUNT_PATH;
    const tailscaleUrl =
      typeof parsed.tailscaleUrl === "string" && parsed.tailscaleUrl.trim().length > 0
        ? parsed.tailscaleUrl.trim().replace(/\/+$/u, "")
        : undefined;
    const agentVersion =
      typeof parsed.agentVersion === "number" &&
      Number.isInteger(parsed.agentVersion) &&
      parsed.agentVersion > 0
        ? parsed.agentVersion
        : undefined;
    const label =
      typeof parsed.label === "string" && parsed.label.trim().length > 0
        ? parsed.label.trim()
        : undefined;
    return {
      version: 1,
      ...(agentVersion !== undefined ? { agentVersion } : {}),
      port: parsed.port,
      token: parsed.token.trim(),
      mountPath,
      ...(tailscaleUrl ? { tailscaleUrl } : {}),
      ...(label ? { label } : {}),
    };
  } catch {
    return null;
  }
}

export function readMacAgentConfig(
  configPath = resolveMacAgentConfigPath(),
): HaloMacAgentStoredConfig | null {
  try {
    const raw = NodeFS.readFileSync(configPath, "utf8");
    return parseMacAgentConfig(raw);
  } catch {
    return null;
  }
}

export function writeMacAgentConfig(
  config: HaloMacAgentStoredConfig,
  configPath = resolveMacAgentConfigPath(),
): void {
  const dir = NodePath.dirname(configPath);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${configPath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  NodeFS.chmodSync(tempPath, 0o600);
  NodeFS.renameSync(tempPath, configPath);
}

export function verifyBearerToken(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!match?.[1]) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return NodeCrypto.timingSafeEqual(provided, expected);
}
