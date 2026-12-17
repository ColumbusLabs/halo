// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch, effecttsgo/global-timers -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import {
  generateMacAgentToken,
  HALO_MAC_AGENT_DEFAULT_PORT,
  HALO_MAC_AGENT_LAUNCHD_LABEL,
  HALO_MAC_AGENT_MOUNT_PATH,
  HALO_MAC_AGENT_VERSION,
  readMacAgentConfig,
  resolveMacAgentConfigPath,
  resolveMacAgentInstallDir,
  resolveMacAgentLogPath,
  resolveMacAgentPlistPath,
  writeMacAgentConfig,
  type HaloMacAgentStoredConfig,
} from "./config.halo.ts";
import { createMacAgentServer } from "./server.halo.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const AGENT_SOURCE_FILES = [
  "apps.halo.ts",
  "cli.halo.ts",
  "config.halo.ts",
  "metrics.halo.ts",
  "server.halo.ts",
  "services.halo.ts",
] as const;

const TAILSCALE_BINARIES = [
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "tailscale",
];

const STABLE_NODE_PATHS = ["/opt/homebrew/bin/node", "/usr/local/bin/node"] as const;

export function resolveStableNodePath(
  deps: {
    readonly existsSync?: (path: string) => boolean;
    readonly execPath?: string;
  } = {},
): string {
  const existsSync = deps.existsSync ?? NodeFS.existsSync;
  // Prefer stable symlink paths over Cellar/versioned realpaths so `brew upgrade node`
  // never leaves the LaunchAgent pointing at a deleted Node version.
  for (const candidate of STABLE_NODE_PATHS) {
    if (existsSync(candidate)) return candidate;
  }
  return deps.execPath ?? process.execPath;
}

export function extractPlistNodePath(plistXml: string): string | null {
  const match = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/u.exec(
    plistXml,
  );
  return match?.[1] ?? null;
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildLaunchAgentPlist(input: {
  readonly label: string;
  readonly nodePath: string;
  readonly entryPath: string;
  readonly logPath: string;
  readonly configPath: string;
}): string {
  const args = [input.nodePath, input.entryPath, "serve", "--config", input.configPath];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(input.label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    "  </array>",
    "  <key>LimitLoadToSessionType</key>",
    "  <string>Aqua</string>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(input.logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(input.logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

async function resolveTailscaleBinary(): Promise<string | null> {
  for (const candidate of TAILSCALE_BINARIES) {
    if (candidate.startsWith("/") && !NodeFS.existsSync(candidate)) continue;
    try {
      await execFile(candidate, ["version"], { timeout: 3_000 });
      return candidate;
    } catch {
      // Try next path.
    }
  }
  return null;
}

interface TailscaleSelfInfo {
  readonly dnsName?: string;
  readonly hostName?: string;
  readonly httpsServeEnabled?: boolean;
}

async function readTailscaleSelfInfo(tailscaleBin: string): Promise<TailscaleSelfInfo> {
  try {
    const { stdout } = await execFile(tailscaleBin, ["status", "--self", "--json"], {
      timeout: 5_000,
    });
    const parsed = JSON.parse(stdout) as {
      readonly Self?: {
        readonly DNSName?: string;
        readonly HostName?: string;
        readonly Capabilities?: readonly string[];
      };
      readonly CertDomains?: readonly string[];
    };
    const dnsName = parsed.Self?.DNSName?.trim().replace(/\.$/u, "");
    const hostName = parsed.Self?.HostName?.trim();
    const hasCertDomains = Array.isArray(parsed.CertDomains) && parsed.CertDomains.length > 0;
    const hasHttpsCap =
      Array.isArray(parsed.Self?.Capabilities) && parsed.Self.Capabilities.includes("https");
    const httpsServeEnabled =
      parsed.CertDomains !== undefined || parsed.Self?.Capabilities !== undefined
        ? hasCertDomains || hasHttpsCap
        : undefined;
    return {
      ...(dnsName ? { dnsName } : {}),
      ...(hostName ? { hostName } : {}),
      ...(httpsServeEnabled !== undefined ? { httpsServeEnabled } : {}),
    };
  } catch {
    return {};
  }
}

function getFlagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function bootstrapLaunchAgent(domainTarget: string, plistPath: string): Promise<void> {
  let lastError: unknown;
  // launchd can transiently return exit code 5 immediately after bootout while tearing down the old job.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await execFile("/bin/launchctl", ["bootstrap", domainTarget, plistPath], { timeout: 10_000 });
      return;
    } catch (error) {
      lastError = error;
      await waitMs(300 * (attempt + 1));
    }
  }
  throw lastError;
}

async function runServe(args: readonly string[]): Promise<void> {
  const configPath = getFlagValue(args, "--config") ?? resolveMacAgentConfigPath();
  const config = readMacAgentConfig(configPath);
  if (!config) {
    console.error(`Halo Mac agent config missing or invalid at ${configPath}. Run install first.`);
    process.exitCode = 1;
    return;
  }

  const server = createMacAgentServer({
    token: config.token,
    mountPath: config.mountPath,
    ...(config.label ? { label: config.label } : {}),
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "127.0.0.1", () => {
      console.log(
        `[halo-mac-agent] listening on http://127.0.0.1:${config.port}${config.mountPath}`,
      );
      resolve();
    });
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

async function runInstall(args: readonly string[]): Promise<void> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone LaunchAgent CLI has no Effect runtime.
  if (NodeOS.platform() !== "darwin") {
    throw new Error("Halo Mac agent LaunchAgent installation is only supported on macOS.");
  }

  const configPath = resolveMacAgentConfigPath();
  const installDir = resolveMacAgentInstallDir();
  const plistPath = resolveMacAgentPlistPath();
  const logPath = resolveMacAgentLogPath();
  const portArg = getFlagValue(args, "--port");
  const existing = readMacAgentConfig(configPath);
  const port = portArg ? Number(portArg) : (existing?.port ?? HALO_MAC_AGENT_DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid port: ${String(portArg)}`);
  }

  const tailscaleBin = await resolveTailscaleBinary();
  const tailscaleInfo = tailscaleBin ? await readTailscaleSelfInfo(tailscaleBin) : {};
  const mountPath = existing?.mountPath ?? HALO_MAC_AGENT_MOUNT_PATH;
  const label = tailscaleInfo.hostName ?? existing?.label ?? NodeOS.hostname();

  // Copy the self-contained agent files into ~/.t3/halo-mac-agent so branch switches or worktree
  // cleanups never break the LaunchAgent.
  const sourceDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  NodeFS.mkdirSync(installDir, { recursive: true, mode: 0o700 });
  for (const file of AGENT_SOURCE_FILES) {
    NodeFS.copyFileSync(NodePath.join(sourceDir, file), NodePath.join(installDir, file));
  }

  const initialConfig: HaloMacAgentStoredConfig = {
    version: 1,
    agentVersion: HALO_MAC_AGENT_VERSION,
    port,
    token: existing?.token ?? generateMacAgentToken(),
    mountPath,
    ...(existing?.tailscaleUrl ? { tailscaleUrl: existing.tailscaleUrl } : {}),
    label,
  };
  writeMacAgentConfig(initialConfig, configPath);

  const nodePath = resolveStableNodePath();
  const entryPath = NodePath.join(installDir, "cli.halo.ts");
  const plist = buildLaunchAgentPlist({
    label: HALO_MAC_AGENT_LAUNCHD_LABEL,
    nodePath,
    entryPath,
    logPath,
    configPath,
  });

  NodeFS.mkdirSync(NodePath.dirname(plistPath), { recursive: true });
  NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
  NodeFS.writeFileSync(plistPath, plist, { mode: 0o644 });

  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error("Could not determine macOS user ID for launchctl.");
  }
  const domainTarget = `gui/${uid}`;
  const serviceTarget = `${domainTarget}/${HALO_MAC_AGENT_LAUNCHD_LABEL}`;

  // Boot out any prior instance first (ignore if not loaded), then bootstrap with retry.
  await execFile("/bin/launchctl", ["bootout", serviceTarget], { timeout: 10_000 }).catch(() => {});
  await bootstrapLaunchAgent(domainTarget, plistPath);
  await execFile("/bin/launchctl", ["kickstart", "-k", serviceTarget], { timeout: 10_000 }).catch(
    () => {},
  );

  // Verify local health before touching Tailscale Serve.
  let healthy = false;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/health`);
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      // Retry shortly.
    }
    await waitMs(200);
  }

  let tailscaleUrl: string | undefined;
  let tailscaleNote = "Tailscale CLI not found";

  if (tailscaleBin) {
    if (tailscaleInfo.httpsServeEnabled === false) {
      tailscaleNote =
        "Tailscale HTTPS certificates are disabled on this tailnet (enable at https://login.tailscale.com/admin/dns)";
    } else if (!tailscaleInfo.dnsName) {
      tailscaleNote = "Tailscale MagicDNS name unavailable (is Tailscale connected?)";
    } else {
      try {
        await execFile(
          tailscaleBin,
          ["serve", "--bg", "--https=443", `--set-path=${mountPath}`, `http://127.0.0.1:${port}`],
          { timeout: 15_000 },
        );
        tailscaleUrl = `https://${tailscaleInfo.dnsName}${mountPath}`;
        tailscaleNote = tailscaleUrl;
      } catch (error) {
        tailscaleNote = `Tailscale Serve failed (${error instanceof Error ? error.message : String(error)})`;
      }
    }
  }

  const finalConfig: HaloMacAgentStoredConfig = {
    version: 1,
    agentVersion: HALO_MAC_AGENT_VERSION,
    port,
    token: initialConfig.token,
    mountPath,
    ...(tailscaleUrl ? { tailscaleUrl } : {}),
    label,
  };
  writeMacAgentConfig(finalConfig, configPath);

  console.log("Halo Mac agent installed and running.");
  console.log(`  LaunchAgent: ${plistPath}`);
  console.log(`  Node binary: ${nodePath}`);
  console.log(`  Local:       http://127.0.0.1:${port}`);
  console.log(`  Tailscale:   ${tailscaleNote}`);
  console.log(
    `  Health:      ${healthy ? "OK" : "Starting (check ~/Library/Logs/halo-mac-agent.log)"}`,
  );
  if (args.includes("--show-token")) {
    console.log(`  Token:       ${finalConfig.token}`);
  } else {
    console.log(
      "  Token:       saved in ~/.t3/halo-mac-agent.json (auto-paired with Halo Mobile; pass --show-token to print)",
    );
  }
}

async function runUninstall(): Promise<void> {
  const plistPath = resolveMacAgentPlistPath();
  const configPath = resolveMacAgentConfigPath();
  const installDir = resolveMacAgentInstallDir();
  const config = readMacAgentConfig(configPath);
  const mountPath = config?.mountPath ?? HALO_MAC_AGENT_MOUNT_PATH;
  const uid = process.getuid?.();

  if (uid !== undefined) {
    await execFile("/bin/launchctl", ["bootout", `gui/${uid}/${HALO_MAC_AGENT_LAUNCHD_LABEL}`], {
      timeout: 10_000,
    }).catch(() => {});
  }
  NodeFS.rmSync(plistPath, { force: true });
  NodeFS.rmSync(configPath, { force: true });
  NodeFS.rmSync(installDir, { recursive: true, force: true });

  const tailscaleBin = await resolveTailscaleBinary();
  if (tailscaleBin) {
    await execFile(tailscaleBin, ["serve", "--https=443", `--set-path=${mountPath}`, "off"], {
      timeout: 10_000,
    }).catch(() => {});
  }

  console.log(
    "Halo Mac agent uninstalled (LaunchAgent, ~/.t3/halo-mac-agent*, and Tailscale /_halo-mac route removed).",
  );
}

function checkInstalledDrift(): readonly string[] {
  const warnings: string[] = [];
  const plistPath = resolveMacAgentPlistPath();
  const installDir = resolveMacAgentInstallDir();
  const sourceDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

  if (NodeFS.existsSync(plistPath)) {
    const plistNode = extractPlistNodePath(NodeFS.readFileSync(plistPath, "utf8"));
    if (plistNode && !NodeFS.existsSync(plistNode)) {
      warnings.push(`LaunchAgent Node binary is missing (${plistNode}); re-run install.`);
    }
  } else {
    warnings.push(`LaunchAgent plist missing at ${plistPath}; re-run install.`);
  }

  if (
    NodePath.resolve(sourceDir) !== NodePath.resolve(installDir) &&
    NodeFS.existsSync(installDir)
  ) {
    const drifted: string[] = [];
    for (const file of AGENT_SOURCE_FILES) {
      const src = NodePath.join(sourceDir, file);
      const dst = NodePath.join(installDir, file);
      if (
        !NodeFS.existsSync(dst) ||
        NodeFS.readFileSync(src, "utf8") !== NodeFS.readFileSync(dst, "utf8")
      ) {
        drifted.push(file);
      }
    }
    if (drifted.length > 0) {
      warnings.push(
        `Installed agent files differ from this checkout (${drifted.join(", ")}); re-run install to update.`,
      );
    }
  }
  return warnings;
}

async function runStatus(args: readonly string[]): Promise<void> {
  const config = readMacAgentConfig();
  if (!config) {
    console.log("Halo Mac agent is not installed (~/.t3/halo-mac-agent.json not found).");
    process.exitCode = 1;
    return;
  }

  let healthOk = false;
  let statusSummary = "unreachable";
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/v1/status`, {
      headers: { authorization: `Bearer ${config.token}` },
    });
    if (res.ok) {
      healthOk = true;
      const body = (await res.json()) as {
        cpuUtilization: number | null;
        usedMemoryBytes: number;
        totalMemoryBytes: number;
        memoryPressure: string;
        apps: Array<{ name: string; running: boolean }>;
      };
      const cpuPct =
        body.cpuUtilization === null ? "n/a" : `${Math.round(body.cpuUtilization * 100)}%`;
      const ramGb = `${(body.usedMemoryBytes / 1024 ** 3).toFixed(1)}/${(body.totalMemoryBytes / 1024 ** 3).toFixed(1)} GB`;
      const runningApps = body.apps.filter((app) => app.running).map((app) => app.name);
      statusSummary = `CPU ${cpuPct}, RAM ${ramGb} (${body.memoryPressure}), Running: ${runningApps.join(", ") || "none"}`;
    }
  } catch {
    healthOk = false;
  }

  const installedVersionLabel =
    config.agentVersion !== undefined ? String(config.agentVersion) : "1 (unrecorded)";
  console.log(`Halo Mac agent: ${healthOk ? "running" : "stopped"}`);
  console.log(
    `  Helper version: installed ${installedVersionLabel}, current ${HALO_MAC_AGENT_VERSION}`,
  );
  console.log(`  Local:     http://127.0.0.1:${config.port}`);
  console.log(`  Tailscale: ${config.tailscaleUrl ?? "not configured"}`);
  console.log(`  Status:    ${statusSummary}`);
  for (const warning of checkInstalledDrift()) {
    console.log(`  Warning:   ${warning}`);
  }
  if (args.includes("--show-token")) {
    console.log(`  Token:     ${config.token}`);
    if (config.tailscaleUrl) {
      console.log(
        `  Pair JSON: ${JSON.stringify({ baseUrl: config.tailscaleUrl, token: config.token, label: config.label })}`,
      );
    }
  }
}

async function main(): Promise<void> {
  const [command = "status", ...args] = process.argv.slice(2);
  switch (command) {
    case "serve":
      await runServe(args);
      return;
    case "install":
      await runInstall(args);
      return;
    case "uninstall":
      await runUninstall();
      return;
    case "status":
      await runStatus(args);
      return;
    default:
      console.error(`Unknown command: ${command}. Expected: install | uninstall | status | serve`);
      process.exitCode = 1;
  }
}

if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
