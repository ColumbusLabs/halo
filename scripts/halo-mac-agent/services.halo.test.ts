// oxlint-disable effecttsgo/node-builtin-import -- Creates isolated temp fixtures for standalone LaunchAgent unit tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  createServicesSampler,
  parseLaunchctlPrint,
  readPushWatcherStatus,
  summarizePushLog,
  type HaloMacPushWatcherStatus,
} from "./services.halo.ts";

describe("halo-mac-agent services", () => {
  it("parses launchctl print output for running, stopped, and never-exited jobs", () => {
    expect(
      parseLaunchctlPrint(
        [
          "gui/501/com.columbuslabs.halo-push = {",
          "\tactive count = 1",
          "\tstate = running",
          "\tpid = 25982",
          "\tlast exit code = 0",
          "\t\tstate = active",
          "}",
        ].join("\n"),
      ),
    ).toEqual({
      running: true,
      pid: 25982,
      lastExitCode: 0,
    });

    expect(
      parseLaunchctlPrint(
        [
          "gui/501/com.columbuslabs.halo-push = {",
          "\tactive count = 0",
          "\tstate = not running",
          "\tlast exit code = 1",
          "}",
        ].join("\n"),
      ),
    ).toEqual({
      running: false,
      pid: null,
      lastExitCode: 1,
    });

    expect(
      parseLaunchctlPrint(
        [
          "gui/501/com.columbuslabs.halo-push = {",
          "\tstate = running",
          "\tpid = 412",
          "\tlast exit code = (never exited)",
          "}",
        ].join("\n"),
      ),
    ).toEqual({
      running: true,
      pid: 412,
      lastExitCode: null,
    });
  });

  it("summarizes push watcher logs with sync lines, errors, truncation, and garbage", () => {
    const syncTs = "2026-12-17T00:17:06.609Z";
    const errTs = "2026-12-17T00:18:10.000Z";
    const summary = summarizePushLog(
      [
        "",
        "not a timestamped line",
        "bad-tsZ should be ignored",
        `${syncTs} Notification watcher synchronized`,
        `${errTs} Relay disconnected: ECONNRESET`,
        "   ",
        "trailing garbage without timestamp",
      ].join("\n"),
    );

    expect(summary).toEqual({
      lastSynchronizedAt: Date.parse(syncTs),
      lastLogLine: "Relay disconnected: ECONNRESET",
      lastLogAt: Date.parse(errTs),
    });

    const noSync = summarizePushLog(`${errTs} Starting watcher`);
    expect(noSync).toEqual({
      lastSynchronizedAt: null,
      lastLogLine: "Starting watcher",
      lastLogAt: Date.parse(errTs),
    });

    const longMessage = "x".repeat(250);
    const truncated = summarizePushLog(`${errTs} ${longMessage}`);
    expect(truncated.lastLogLine).toBe("x".repeat(200));
    expect(truncated.lastLogLine?.length).toBe(200);
    expect(truncated.lastLogAt).toBe(Date.parse(errTs));
    expect(truncated.lastSynchronizedAt).toBeNull();

    expect(summarizePushLog("garbage only\n\nstill garbage")).toEqual({
      lastSynchronizedAt: null,
      lastLogLine: null,
      lastLogAt: null,
    });
  });

  it("reads push watcher status from filesystem fixtures and never throws", async () => {
    const tmpHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "halo-push-status-test-"));
    try {
      const plistDir = NodePath.join(tmpHome, "Library", "LaunchAgents");
      const logDir = NodePath.join(tmpHome, "Library", "Logs");
      const buildDir = NodePath.join(tmpHome, ".t3", "halo-push");
      NodeFS.mkdirSync(plistDir, { recursive: true });
      NodeFS.mkdirSync(logDir, { recursive: true });
      NodeFS.mkdirSync(buildDir, { recursive: true });

      NodeFS.writeFileSync(NodePath.join(plistDir, "com.columbuslabs.halo-push.plist"), "<plist/>");
      const syncTs = "2026-12-17T00:17:06.609Z";
      NodeFS.writeFileSync(
        NodePath.join(logDir, "halo-push.log"),
        `${syncTs} Notification watcher synchronized\n`,
      );
      NodeFS.writeFileSync(
        NodePath.join(buildDir, "build.json"),
        JSON.stringify({
          commit: "d6f0d70fe5d771b8128e1e24c01ed85c7e0fa71e",
          builtAt: "2026-12-17T00:16:45.592Z",
        }),
      );

      const status = await readPushWatcherStatus({
        homeDir: tmpHome,
        uid: 501,
        exec: async (file, args) => {
          expect(file).toBe("/bin/launchctl");
          expect(args).toEqual(["print", "gui/501/com.columbuslabs.halo-push"]);
          return { stdout: "\tstate = running\n\tpid = 9001\n\tlast exit code = (never exited)\n" };
        },
      });

      expect(status).toEqual({
        installed: true,
        running: true,
        pid: 9001,
        lastExitCode: null,
        lastSynchronizedAt: Date.parse(syncTs),
        lastLogLine: "Notification watcher synchronized",
        lastLogAt: Date.parse(syncTs),
        bundleCommit: "d6f0d70fe5d7",
      });

      const failedExec = await readPushWatcherStatus({
        homeDir: tmpHome,
        uid: 501,
        exec: async () => {
          throw new Error("launchctl failed");
        },
      });
      expect(failedExec.installed).toBe(true);
      expect(failedExec.running).toBe(false);
      expect(failedExec.pid).toBeNull();
      expect(failedExec.lastExitCode).toBeNull();
    } finally {
      NodeFS.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("caches service samples within ttlMs and re-reads after expiry", async () => {
    let clock = 1_000;
    let reads = 0;
    const makeWatcher = (pid: number): HaloMacPushWatcherStatus => ({
      installed: true,
      running: true,
      pid,
      lastExitCode: null,
      lastSynchronizedAt: 1_700_000_000_000,
      lastLogLine: "Notification watcher synchronized",
      lastLogAt: 1_700_000_000_000,
      bundleCommit: "abcdef123456",
    });

    const samplerWithVersion = createServicesSampler({
      ttlMs: 15_000,
      agentVersion: 3,
      now: () => clock,
      read: async () => {
        reads += 1;
        return makeWatcher(100 + reads);
      },
    });

    const first = await samplerWithVersion();
    expect(first.agentVersion).toBe(3);
    expect(first.pushWatcher.pid).toBe(101);
    expect(reads).toBe(1);

    clock = 15_999;
    const second = await samplerWithVersion();
    expect(second).toBe(first);
    expect(reads).toBe(1);

    clock = 16_000;
    const third = await samplerWithVersion();
    expect(third.pushWatcher.pid).toBe(102);
    expect(reads).toBe(2);

    const samplerWithoutVersion = createServicesSampler({
      ttlMs: 15_000,
      now: () => clock,
      read: async () => makeWatcher(200),
    });
    const hostSample = await samplerWithoutVersion();
    expect(hostSample).not.toHaveProperty("agentVersion");
    expect(hostSample.pushWatcher.pid).toBe(200);
  });
});
