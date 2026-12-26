#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { validateConfig } from "./watcher-core.mjs";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const PUSH_LAUNCHD_LABEL = "com.columbuslabs.halo-push";
const STABLE_NODE_PATHS = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024;
const SYNC_MARKER = "Notification watcher synchronized";
const SYNC_TIMEOUT_MS = 30_000;
const SYNC_POLL_INTERVAL_MS = 500;
const BUNDLE_VALIDATION_MARKER = "Cannot read valid watcher configuration";

const pushDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const mobileRoot = NodePath.resolve(pushDir, "..");
const repoRoot = NodePath.resolve(mobileRoot, "..", "..");

export function resolvePushPaths(env = process.env) {
  const userHome = env.HOME?.trim() || NodeOS.homedir();
  const customHome = env.T3CODE_HOME?.trim();
  const home = customHome ? NodePath.resolve(customHome) : NodePath.join(userHome, ".t3");
  const installDir = NodePath.join(home, "halo-push");
  return {
    home,
    installDir,
    bundlePath: NodePath.join(installDir, "watcher.mjs"),
    buildInfoPath: NodePath.join(installDir, "build.json"),
    defaultConfigPath: NodePath.join(userHome, ".config", "halo-push", "watcher.json"),
    plistPath: NodePath.join(userHome, "Library", "LaunchAgents", `${PUSH_LAUNCHD_LABEL}.plist`),
    logPath: NodePath.join(userHome, "Library", "Logs", "halo-push.log"),
    label: PUSH_LAUNCHD_LABEL,
  };
}

export function resolveStableNodePath({
  existsSync = NodeFS.existsSync,
  execPath = process.execPath,
} = {}) {
  for (const candidate of STABLE_NODE_PATHS) {
    if (existsSync(candidate)) return candidate;
  }
  return execPath;
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function xmlUnescape(value) {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export function buildPushLaunchAgentPlist({ label, nodePath, entryPath, configPath, logPath }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${xmlEscape(nodePath)}</string>`,
    `    <string>${xmlEscape(entryPath)}</string>`,
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>HALO_PUSH_CONFIG</key>",
    `    <string>${xmlEscape(configPath)}</string>`,
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>ThrottleInterval</key>",
    "  <integer>20</integer>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function shouldRotateLog(bytes) {
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes > MAX_LOG_SIZE_BYTES;
}

function extractPlistProgramArguments(plistXml) {
  const blockMatch = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(plistXml);
  if (!blockMatch?.[1]) return [];
  const args = [];
  for (const match of blockMatch[1].matchAll(/<string>([^<]*)<\/string>/gu)) {
    if (match[1] !== undefined) args.push(xmlUnescape(match[1]));
  }
  return args;
}

function parseLaunchctlSummary(output) {
  const state = /^\s*state\s*=\s*(.+)$/mu.exec(output)?.[1]?.trim() ?? "unknown";
  const pid = /^\s*pid\s*=\s*(\d+)/mu.exec(output)?.[1]?.trim() ?? "none";
  const lastExitCode = /^\s*last exit code\s*=\s*(.+)$/mu.exec(output)?.[1]?.trim() ?? "unknown";
  return { state, pid, lastExitCode };
}

function parseInstallArgs(args) {
  let configPath;
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--config") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --config");
      }
      configPath = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--config=")) {
      const value = arg.slice("--config=".length);
      if (!value) throw new Error("Missing value for --config");
      configPath = value;
      continue;
    }
    throw new Error(`Unknown install option: ${arg}`);
  }
  return { configPath, dryRun };
}

function formatBytes(bytes) {
  const mb = bytes / (1024 * 1024);
  return `${bytes} bytes (${mb.toFixed(2)} MB)`;
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadAndValidateConfig(configPath) {
  const raw = await NodeFSP.readFile(configPath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // JSON parser diagnostics can include the surrounding credential text.
    throw new Error("Configuration must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Configuration must be a JSON object");
  }
  return validateConfig(parsed);
}

async function buildWatcherBundle(outDir) {
  const { build } = await import("vite-plus");
  await build({
    configFile: false,
    root: mobileRoot,
    logLevel: "warn",
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: "push/watcher.mjs",
      outDir,
      emptyOutDir: true,
      target: "node24",
      minify: false,
      rollupOptions: {
        output: {
          format: "esm",
          entryFileNames: "watcher.mjs",
          codeSplitting: false,
        },
      },
    },
  });
  return NodePath.join(outDir, "watcher.mjs");
}

async function validateBundle(nodePath, bundlePath, scratchDir) {
  const realBundlePath = await NodeFSP.realpath(bundlePath);
  const missingConfig = NodePath.join(scratchDir, "__nonexistent_halo_push_config__.json");
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(nodePath, [realBundlePath], {
      env: { ...process.env, HALO_PUSH_CONFIG: missingConfig },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ ok: false, code, output: `${output}\nTimed out validating bundle`.trim() });
        return;
      }
      resolve({
        ok: code === 1 && output.includes(BUNDLE_VALIDATION_MARKER),
        code,
        output: output.trim(),
      });
    });
  });
}

async function readGitHead() {
  try {
    const { stdout } = await execFile("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      timeout: 5_000,
    });
    const commit = stdout.trim();
    return commit || null;
  } catch {
    return null;
  }
}

async function bootstrapLaunchAgent(domainTarget, plistPath) {
  let lastError;
  // launchd can transiently return exit code 5 immediately after bootout while tearing down the old job.
  for (let attempt = 0; attempt < 4; attempt += 1) {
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

async function readLogFromOffset(logPath, offset) {
  let handle;
  try {
    handle = await NodeFSP.open(logPath, "r");
    const stat = await handle.stat();
    const start = stat.size < offset ? 0 : offset;
    const length = stat.size - start;
    if (length <= 0) return "";
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.toString("utf8", 0, bytesRead);
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  } finally {
    await handle?.close();
  }
}

async function waitForSync(logPath, offset, timeoutMs = SYNC_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const chunk = await readLogFromOffset(logPath, offset);
    if (chunk.includes(SYNC_MARKER)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await waitMs(Math.min(SYNC_POLL_INTERVAL_MS, remaining));
  }
}

async function readTailLines(logPath, lineCount) {
  try {
    const raw = await NodeFSP.readFile(logPath, "utf8");
    const lines = raw.split(/\r?\n/u);
    if (lines.length > 0 && lines.at(-1) === "") lines.pop();
    return lines.slice(-lineCount);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function readFileSize(filePath) {
  try {
    const stat = await NodeFSP.stat(filePath);
    return stat.size;
  } catch (error) {
    if (error?.code === "ENOENT") return 0;
    throw error;
  }
}

async function runInstall(args) {
  const { configPath: configArg, dryRun } = parseInstallArgs(args);
  const paths = resolvePushPaths();
  const configPath = configArg ? NodePath.resolve(configArg) : paths.defaultConfigPath;

  try {
    await loadAndValidateConfig(configPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Invalid watcher configuration at ${configPath}: ${message}`);
    process.exitCode = 1;
    return;
  }

  if (!dryRun) {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone LaunchAgent installer has no Effect runtime.
    if (NodeOS.platform() !== "darwin") {
      throw new Error("Halo push watcher LaunchAgent installation is only supported on macOS.");
    }
  }

  const nodePath = resolveStableNodePath();
  let buildDir;
  if (dryRun) {
    const tempRoot = await NodeFSP.realpath(NodeOS.tmpdir());
    buildDir = await NodeFSP.mkdtemp(NodePath.join(tempRoot, "halo-push-build-"));
  } else {
    await NodeFSP.mkdir(paths.installDir, { recursive: true, mode: 0o700 });
    await NodeFSP.chmod(paths.installDir, 0o700);
    buildDir = NodePath.join(
      paths.installDir,
      `.build-${process.pid}-${NodeCrypto.randomBytes(6).toString("hex")}`,
    );
    await NodeFSP.mkdir(buildDir, { recursive: true, mode: 0o700 });
  }

  try {
    const builtBundlePath = await buildWatcherBundle(buildDir);
    const bundleStat = await NodeFSP.stat(builtBundlePath);
    const validation = await validateBundle(nodePath, builtBundlePath, buildDir);
    if (!validation.ok) {
      console.error(
        `Built watcher bundle failed validation (exit code ${String(validation.code)}):`,
      );
      if (validation.output) console.error(validation.output);
      process.exitCode = 1;
      return;
    }

    const plistXml = buildPushLaunchAgentPlist({
      label: paths.label,
      nodePath,
      entryPath: paths.bundlePath,
      configPath,
      logPath: paths.logPath,
    });

    if (dryRun) {
      console.log("Dry run complete (no files installed or LaunchAgent modified).");
      console.log(`  Built bundle: ${builtBundlePath} (${formatBytes(bundleStat.size)})`);
      console.log(`  Label:        ${paths.label}`);
      console.log(`  Node binary:  ${nodePath}`);
      console.log(`  Install dir:  ${paths.installDir}`);
      console.log(`  Bundle path:  ${paths.bundlePath}`);
      console.log(`  Build info:   ${paths.buildInfoPath}`);
      console.log(`  Config path:  ${configPath}`);
      console.log(`  Plist path:   ${paths.plistPath}`);
      console.log(`  Log path:     ${paths.logPath}`);
      console.log("");
      process.stdout.write(plistXml);
      return;
    }

    const uid = process.getuid?.();
    if (uid === undefined) {
      throw new Error("Could not determine macOS user ID for launchctl.");
    }

    await NodeFSP.rename(builtBundlePath, paths.bundlePath);
    const buildInfo = {
      commit: await readGitHead(),
      builtAt: new Date().toISOString(),
    };
    const buildInfoTemp = NodePath.join(
      paths.installDir,
      `.build-info-${process.pid}-${NodeCrypto.randomBytes(4).toString("hex")}.tmp`,
    );
    await NodeFSP.writeFile(buildInfoTemp, `${JSON.stringify(buildInfo, null, 2)}\n`, {
      mode: 0o600,
    });
    await NodeFSP.rename(buildInfoTemp, paths.buildInfoPath);

    await NodeFSP.mkdir(NodePath.dirname(paths.logPath), { recursive: true });
    const existingLogSize = await readFileSize(paths.logPath);
    if (shouldRotateLog(existingLogSize)) {
      await NodeFSP.rename(paths.logPath, `${paths.logPath}.1`);
    }
    const logOffsetBeforeRestart = await readFileSize(paths.logPath);

    await NodeFSP.mkdir(NodePath.dirname(paths.plistPath), { recursive: true });
    await NodeFSP.writeFile(paths.plistPath, plistXml, { mode: 0o644 });
    await NodeFSP.chmod(paths.plistPath, 0o644);

    const domainTarget = `gui/${uid}`;
    const serviceTarget = `${domainTarget}/${paths.label}`;
    await execFile("/bin/launchctl", ["bootout", serviceTarget], { timeout: 10_000 }).catch(
      () => {},
    );
    await bootstrapLaunchAgent(domainTarget, paths.plistPath);
    await execFile("/bin/launchctl", ["kickstart", "-k", serviceTarget], { timeout: 10_000 }).catch(
      () => {},
    );

    const synchronized = await waitForSync(paths.logPath, logOffsetBeforeRestart);
    if (!synchronized) {
      console.error(
        `Timed out waiting for "${SYNC_MARKER}" in ${paths.logPath} (LaunchAgent remains installed).`,
      );
      const tail = await readTailLines(paths.logPath, 20);
      if (tail && tail.length > 0) {
        console.error("Last 20 log lines:");
        for (const line of tail) console.error(line);
      } else {
        console.error("Log file is empty or has not been created yet.");
      }
      process.exitCode = 1;
      return;
    }

    console.log("Halo push watcher installed and synchronized.");
    console.log(`  Bundle: ${paths.bundlePath} (${formatBytes(bundleStat.size)})`);
    console.log(`  Commit: ${buildInfo.commit ?? "unknown"}`);
    console.log(`  Plist:  ${paths.plistPath}`);
    console.log(`  Log:    ${paths.logPath}`);
    console.log(
      "Note: Legacy ~/.config/halo-push/watcher*.log files are no longer written and can be deleted.",
    );
  } finally {
    await NodeFSP.rm(buildDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runUninstall() {
  const paths = resolvePushPaths();
  const uid = process.getuid?.();
  if (uid !== undefined) {
    await execFile("/bin/launchctl", ["bootout", `gui/${uid}/${paths.label}`], {
      timeout: 10_000,
    }).catch(() => {});
  }
  await NodeFSP.rm(paths.plistPath, { force: true });

  console.log("Halo push watcher LaunchAgent unloaded and plist removed.");
  console.log(`  Removed plist: ${paths.plistPath}`);
  console.log("Kept:");
  console.log(`  Install dir:   ${paths.installDir}`);
  console.log(`  Config:        ${paths.defaultConfigPath}`);
  console.log(`  Log:           ${paths.logPath}`);
}

async function runStatus() {
  const paths = resolvePushPaths();
  const uid = process.getuid?.();

  let launchdLine = "not loaded";
  if (uid !== undefined) {
    try {
      const { stdout } = await execFile("/bin/launchctl", ["print", `gui/${uid}/${paths.label}`], {
        timeout: 10_000,
      });
      const summary = parseLaunchctlSummary(stdout);
      launchdLine = `state=${summary.state}, pid=${summary.pid}, last exit code=${summary.lastExitCode}`;
    } catch {
      launchdLine = "not loaded";
    }
  }

  let plistProgram = "plist not found";
  try {
    const plistXml = await NodeFSP.readFile(paths.plistPath, "utf8");
    const programArgs = extractPlistProgramArguments(plistXml);
    plistProgram = programArgs[1] ?? programArgs[0] ?? "(no ProgramArguments found)";
  } catch (error) {
    if (error?.code !== "ENOENT") {
      plistProgram = `unreadable (${error instanceof Error ? error.message : String(error)})`;
    }
  }

  let buildInfoSummary = "not found";
  try {
    const raw = await NodeFSP.readFile(paths.buildInfoPath, "utf8");
    const parsed = JSON.parse(raw);
    buildInfoSummary = JSON.stringify(parsed);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      buildInfoSummary = `unreadable (${error instanceof Error ? error.message : String(error)})`;
    }
  }

  const tailLines = await readTailLines(paths.logPath, 5);

  console.log(`Halo push watcher (${paths.label})`);
  console.log(`  launchd:    ${launchdLine}`);
  console.log(`  plist:      ${paths.plistPath}`);
  console.log(`  program:    ${plistProgram}`);
  console.log(`  build.json: ${buildInfoSummary}`);
  console.log(`  log:        ${paths.logPath}`);
  if (tailLines === null) {
    console.log("  last 5 log lines: (log file not found)");
  } else if (tailLines.length === 0) {
    console.log("  last 5 log lines: (empty)");
  } else {
    console.log("  last 5 log lines:");
    for (const line of tailLines) {
      console.log(`    ${line}`);
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  const [command = "status", ...args] = argv;
  switch (command) {
    case "install":
      await runInstall(args);
      return;
    case "uninstall":
      await runUninstall();
      return;
    case "status":
      await runStatus();
      return;
    default:
      console.error(`Unknown command: ${command}. Expected: install | uninstall | status`);
      process.exitCode = 1;
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url;

if (isDirectEntry) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
