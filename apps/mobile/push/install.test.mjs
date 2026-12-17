import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import { test } from "vitest";
import {
  buildPushLaunchAgentPlist,
  resolvePushPaths,
  resolveStableNodePath,
  shouldRotateLog,
} from "./install.mjs";

test("resolvePushPaths uses HOME/.t3 by default", () => {
  const paths = resolvePushPaths({ HOME: "/Users/alice" });
  NodeAssert.deepEqual(paths, {
    home: "/Users/alice/.t3",
    installDir: "/Users/alice/.t3/halo-push",
    bundlePath: "/Users/alice/.t3/halo-push/watcher.mjs",
    buildInfoPath: "/Users/alice/.t3/halo-push/build.json",
    defaultConfigPath: "/Users/alice/.config/halo-push/watcher.json",
    plistPath: "/Users/alice/Library/LaunchAgents/com.columbuslabs.halo-push.plist",
    logPath: "/Users/alice/Library/Logs/halo-push.log",
    label: "com.columbuslabs.halo-push",
  });
});

test("resolvePushPaths honors trimmed and resolved T3CODE_HOME", () => {
  const paths = resolvePushPaths({
    HOME: "/Users/alice",
    T3CODE_HOME: "  /tmp/custom-home/../halo-home  ",
  });
  const expectedHome = NodePath.resolve("/tmp/custom-home/../halo-home");
  NodeAssert.equal(paths.home, expectedHome);
  NodeAssert.equal(paths.installDir, NodePath.join(expectedHome, "halo-push"));
  NodeAssert.equal(paths.bundlePath, NodePath.join(expectedHome, "halo-push", "watcher.mjs"));
  NodeAssert.equal(paths.buildInfoPath, NodePath.join(expectedHome, "halo-push", "build.json"));
  NodeAssert.equal(paths.defaultConfigPath, "/Users/alice/.config/halo-push/watcher.json");
  NodeAssert.equal(
    paths.plistPath,
    "/Users/alice/Library/LaunchAgents/com.columbuslabs.halo-push.plist",
  );
  NodeAssert.equal(paths.logPath, "/Users/alice/Library/Logs/halo-push.log");
  NodeAssert.equal(paths.label, "com.columbuslabs.halo-push");
});

test("resolveStableNodePath prefers Homebrew then /usr/local then execPath", () => {
  NodeAssert.equal(
    resolveStableNodePath({
      existsSync: (candidate) =>
        candidate === "/opt/homebrew/bin/node" || candidate === "/usr/local/bin/node",
      execPath: "/opt/homebrew/Cellar/node/26.12.1/bin/node",
    }),
    "/opt/homebrew/bin/node",
  );

  NodeAssert.equal(
    resolveStableNodePath({
      existsSync: (candidate) => candidate === "/usr/local/bin/node",
      execPath: "/Users/alice/.nvm/versions/node/v26/bin/node",
    }),
    "/usr/local/bin/node",
  );

  NodeAssert.equal(
    resolveStableNodePath({
      existsSync: () => false,
      execPath: "/custom/bin/node",
    }),
    "/custom/bin/node",
  );
});

test("buildPushLaunchAgentPlist includes expected keys and XML-escapes values", () => {
  const plist = buildPushLaunchAgentPlist({
    label: "com.columbuslabs.halo-push",
    nodePath: "/opt/homebrew/bin/node",
    entryPath: "/Users/a&b/.t3/halo-push/watcher.mjs",
    configPath: `/Users/a&b/<cfg>/"prod"/'watcher'.json`,
    logPath: "/Users/a&b/Library/Logs/halo-push.log",
  });

  NodeAssert.match(plist, /<key>Label<\/key>\s*<string>com\.columbuslabs\.halo-push<\/string>/);
  NodeAssert.match(
    plist,
    /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/opt\/homebrew\/bin\/node<\/string>\s*<string>\/Users\/a&amp;b\/\.t3\/halo-push\/watcher\.mjs<\/string>\s*<\/array>/,
  );
  NodeAssert.match(
    plist,
    /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>HALO_PUSH_CONFIG<\/key>\s*<string>\/Users\/a&amp;b\/&lt;cfg&gt;\/&quot;prod&quot;\/&apos;watcher&apos;\.json<\/string>\s*<\/dict>/,
  );
  NodeAssert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  NodeAssert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  NodeAssert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>20<\/integer>/);
  NodeAssert.match(
    plist,
    /<key>StandardOutPath<\/key>\s*<string>\/Users\/a&amp;b\/Library\/Logs\/halo-push\.log<\/string>/,
  );
  NodeAssert.match(
    plist,
    /<key>StandardErrorPath<\/key>\s*<string>\/Users\/a&amp;b\/Library\/Logs\/halo-push\.log<\/string>/,
  );
  NodeAssert.equal(plist.includes("a&b"), false);
});

test("shouldRotateLog rotates strictly above 5 MiB", () => {
  const fiveMiB = 5 * 1024 * 1024;
  NodeAssert.equal(shouldRotateLog(0), false);
  NodeAssert.equal(shouldRotateLog(fiveMiB - 1), false);
  NodeAssert.equal(shouldRotateLog(fiveMiB), false);
  NodeAssert.equal(shouldRotateLog(fiveMiB + 1), true);
  NodeAssert.equal(shouldRotateLog(10 * 1024 * 1024), true);
  NodeAssert.equal(shouldRotateLog(Number.NaN), false);
});
