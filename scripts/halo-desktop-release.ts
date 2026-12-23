#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { acquireDevRunnerLock } from "./lib/dev-runner-lock.ts";
import { HALO_DESKTOP_UPDATE_REPOSITORY } from "./lib/halo-desktop-build.ts";
import { loadRepoEnv } from "./lib/public-config.ts";

class HaloDesktopReleaseError extends Schema.TaggedError<
  HaloDesktopReleaseError,
  { readonly brand: unique symbol }
>()("HaloDesktopReleaseError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const HALO_INTERIM = /^(\d+)\.(\d+)\.(\d+)-halo\.(\d+)$/;

export interface UpstreamRelease {
  readonly version: string;
  readonly commit: string;
}

/** Stable upstream releases from `git ls-remote --tags`, newest first, at their peeled commits. */
export function parseUpstreamReleases(lsRemote: string): UpstreamRelease[] {
  const commits = new Map<string, string>();
  for (const line of lsRemote.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith("refs/tags/")) continue;
    const peeled = ref.endsWith("^{}");
    const tag = ref.slice("refs/tags/".length, peeled ? -3 : undefined);
    if (!STABLE_TAG.test(tag)) continue;
    if (peeled || !commits.has(tag)) commits.set(tag, sha);
  }
  return [...commits]
    .map(([tag, commit]) => ({ version: tag.slice(1), commit }))
    .toSorted((a, b) => compareStable(b.version, a.version));
}

function stableParts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`Not a release version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareStable(a: string, b: string): number {
  const [x, y] = [stableParts(a), stableParts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/**
 * Halo ships each T3 Code release under the same version. A release asked for in between is a
 * prerelease of the next patch (`0.1.16-halo.1`), which sorts after `0.1.15` and before `0.1.16`,
 * so the updater moves every install forward and the next T3 Code release still supersedes it.
 */
export function chooseHaloDesktopVersion(input: {
  readonly upstream: string;
  readonly released: ReadonlyArray<string>;
  readonly now: boolean;
}): string | null {
  if (!input.released.includes(input.upstream)) return input.upstream;
  if (!input.now) return null;
  const [major, minor, patch] = stableParts(input.upstream);
  const next = `${major}.${minor}.${patch + 1}`;
  const taken = input.released.flatMap((version) => {
    const match = HALO_INTERIM.exec(version);
    return match && `${match[1]}.${match[2]}.${match[3]}` === next ? [Number(match[4])] : [];
  });
  return `${next}-halo.${Math.max(0, ...taken) + 1}`;
}

const run = Effect.fn("haloDesktopRelease.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env?: Record<string, string>;
    readonly quiet?: boolean;
  },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, [...args], {
      cwd: options.cwd,
      ...(options.env ? { env: options.env, extendEnv: true } : {}),
      stderr: options.quiet ? "pipe" : "inherit",
    }),
  );
  const text = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
  return { code: yield* child.exitCode, text };
}, Effect.scoped);

const runOrFail = Effect.fn("haloDesktopRelease.runOrFail")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env?: Record<string, string> },
) {
  const result = yield* run(command, args, options);
  if (result.code !== 0) {
    return yield* new HaloDesktopReleaseError({
      message: `${command} ${args.slice(0, 2).join(" ")} failed (exit ${result.code}).`,
    });
  }
  return result.text;
});

const GitHubRelease = Schema.Struct({
  tagName: Schema.String,
  isDraft: Schema.Boolean,
});
const decodeGitHubReleases = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(GitHubRelease)),
);

export interface HaloReleaseInventory {
  readonly published: ReadonlyArray<string>;
  readonly drafts: ReadonlyArray<string>;
}

/** Splits `gh release list --json tagName,isDraft` into published versions and unfinished drafts. */
export function parseHaloReleases(json: string): HaloReleaseInventory {
  const published: string[] = [];
  const drafts: string[] = [];
  for (const entry of decodeGitHubReleases(json)) {
    const tag = entry.tagName.trim();
    if (!tag.startsWith("v")) continue;
    const version = tag.slice(1);
    if (entry.isDraft) drafts.push(version);
    else published.push(version);
  }
  return { published, drafts };
}

/** The commit `git ls-remote` names for exactly `tag`, peeled when annotated; null when absent. */
export function taggedCommit(lsRemote: string, tag: string): string | null {
  let commit: string | null = null;
  for (const line of lsRemote.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha) continue;
    if (ref === `refs/tags/${tag}^{}`) return sha;
    if (ref === `refs/tags/${tag}`) commit = sha;
  }
  return commit;
}

/** Built files the published release is missing. GitHub keeps these names as they are. */
export function missingReleaseAssets(
  files: ReadonlyArray<string>,
  uploaded: ReadonlyArray<string>,
): string[] {
  const names = new Set(uploaded);
  return files.filter((name) => !names.has(name));
}

/**
 * Cargo settings that write `~` in place of the home folder in the Rust resource monitor's panic
 * paths, so the published app does not carry the builder's macOS username. Cargo splits these
 * flags on spaces, so a home folder with a space cannot be remapped.
 */
export function rustPathRemapEnv(home: string): Record<string, string> {
  if (!home.startsWith("/") || /\s/.test(home)) {
    throw new Error(`Cannot remap Rust paths under the home folder ${JSON.stringify(home)}.`);
  }
  return { CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS: `--remap-path-prefix=${home}=~` };
}

const remoteTagCommit = Effect.fn("haloDesktopRelease.remoteTagCommit")(function* (
  repoRoot: string,
  tag: string,
) {
  const text = yield* runOrFail(
    "git",
    [
      "ls-remote",
      `https://github.com/${HALO_DESKTOP_UPDATE_REPOSITORY}.git`,
      `refs/tags/${tag}`,
      `refs/tags/${tag}^{}`,
    ],
    { cwd: repoRoot },
  );
  return taggedCommit(text, tag);
});

const haloReleases = Effect.fn("haloDesktopRelease.haloReleases")(function* (repoRoot: string) {
  const text = yield* runOrFail(
    "gh",
    [
      "release",
      "list",
      "--repo",
      HALO_DESKTOP_UPDATE_REPOSITORY,
      "--limit",
      "200",
      "--json",
      "tagName,isDraft",
    ],
    { cwd: repoRoot },
  );
  return yield* Effect.try({
    try: () => parseHaloReleases(text),
    catch: () =>
      new HaloDesktopReleaseError({
        message: "Could not read Halo GitHub releases from gh output.",
      }),
  });
});

/** The newest T3 Code release Halo's main branch has merged. */
const mergedUpstreamRelease = Effect.fn("haloDesktopRelease.mergedUpstreamRelease")(function* (
  repoRoot: string,
) {
  yield* runOrFail("git", ["fetch", "--quiet", "--no-tags", "origin", "main"], { cwd: repoRoot });
  const tags = yield* runOrFail("git", ["ls-remote", "--tags", "upstream", "refs/tags/v*"], {
    cwd: repoRoot,
  });
  for (const release of parseUpstreamReleases(tags)) {
    const merged = yield* run(
      "git",
      ["merge-base", "--is-ancestor", release.commit, "origin/main"],
      { cwd: repoRoot, quiet: true },
    );
    if (merged.code === 0) return release;
  }
  return yield* new HaloDesktopReleaseError({
    message: "Halo's main branch has not merged any T3 Code release.",
  });
});

const verifyMacApp = Effect.fn("haloDesktopRelease.verifyMacApp")(function* (
  dmg: string,
  scratch: string,
  home: string,
) {
  const mount = `${scratch}/mount`;
  yield* runOrFail(
    "hdiutil",
    ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", mount, "-quiet"],
    {
      cwd: scratch,
    },
  );
  const app = `${mount}/Halo.app`;
  const checks = Effect.gen(function* () {
    yield* runOrFail("codesign", ["--verify", "--deep", "--strict", app], { cwd: scratch });
    yield* runOrFail("xcrun", ["stapler", "validate", app], { cwd: scratch });
    const assessment = yield* run("spctl", ["--assess", "--type", "execute", "-vv", app], {
      cwd: scratch,
      quiet: true,
    });
    if (assessment.code !== 0) {
      return yield* new HaloDesktopReleaseError({
        message: "Gatekeeper rejected the notarized Halo app.",
      });
    }
    // The release is public; a build path would publish the builder's macOS username.
    const leak = yield* run("/usr/bin/grep", ["-rlaF", "--", `${home}/`, app], {
      cwd: scratch,
      quiet: true,
    });
    if (leak.code !== 1) {
      return yield* new HaloDesktopReleaseError({
        message:
          leak.code === 0
            ? `The Halo app contains the build machine's home folder path:\n${leak.text.trim()}`
            : "Could not check the Halo app for the build machine's home folder path.",
      });
    }
  });
  yield* checks.pipe(
    Effect.ensuring(
      run("hdiutil", ["detach", mount, "-quiet"], { cwd: scratch }).pipe(Effect.ignore),
    ),
  );
});

const release = Command.make(
  "halo-desktop-release",
  {
    now: Flag.Boolean("now").pipe(
      Flag.withDescription("Release Halo changes now, even when T3 Code has no new release."),
      Flag.withDefault(false),
    ),
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Print the version that would ship without building it."),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("haloDesktopRelease.main")(function* (options) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = yield* fs.realPath(yield* path.fromFileUrl(new URL("..", import.meta.url)));
    const home = yield* Config.String("HOME");
    const cacheRoot = path.join(home, "Library", "Caches", "com.columbuslabs.halo-desktop-release");
    yield* fs.makeDirectory(cacheRoot, { recursive: true });
    yield* acquireDevRunnerLock(cacheRoot, "Halo desktop release").pipe(
      Effect.mapError(
        (cause) =>
          new HaloDesktopReleaseError({
            message: `Another Halo desktop release is running.`,
            cause,
          }),
      ),
    );

    const upstream = yield* mergedUpstreamRelease(repoRoot);
    const releases = yield* haloReleases(repoRoot);
    const version = chooseHaloDesktopVersion({
      upstream: upstream.version,
      released: releases.published,
      now: options.now,
    });
    if (version === null) {
      yield* Console.log(
        `Halo desktop already ships T3 Code ${upstream.version}. Pass --now to release Halo changes.`,
      );
      return;
    }
    if (releases.drafts.includes(version)) {
      // `gh release create` uploads into a draft, so one left behind may be missing files.
      return yield* new HaloDesktopReleaseError({
        message: `A draft GitHub release already exists for v${version}, possibly from an interrupted upload. Delete it with \`gh release delete v${version} --repo ${HALO_DESKTOP_UPDATE_REPOSITORY} --cleanup-tag\` and release again.`,
      });
    }
    const source = (yield* runOrFail("git", ["rev-parse", "origin/main"], {
      cwd: repoRoot,
    })).trim();
    // `gh release create --target` keeps an existing tag where it is.
    const existingTag = yield* remoteTagCommit(repoRoot, `v${version}`);
    if (existingTag !== null && existingTag !== source) {
      return yield* new HaloDesktopReleaseError({
        message: `Tag v${version} already points at ${existingTag.slice(0, 12)}, not ${source.slice(0, 12)}. Delete the tag before releasing ${version}.`,
      });
    }
    yield* Console.log(
      `Halo desktop ${version} from ${source.slice(0, 12)} (T3 Code ${upstream.version}).`,
    );
    if (options.check) return;

    const keyPath = yield* Config.String("HALO_ASC_KEY_PATH");
    const keyId = yield* Config.String("HALO_ASC_KEY_ID");
    const issuerId = yield* Config.String("HALO_ASC_ISSUER_ID");
    const output = path.join(cacheRoot, version);
    yield* fs.remove(output, { recursive: true, force: true });
    yield* fs.makeDirectory(output, { recursive: true });
    const worktree = path.join(path.dirname(repoRoot), `halo-desktop-release-${version}`);
    yield* Effect.acquireRelease(
      runOrFail("git", ["worktree", "add", "--detach", worktree, source], { cwd: repoRoot }),
      () =>
        run("git", ["worktree", "remove", "--force", worktree], { cwd: repoRoot }).pipe(
          Effect.ignore,
        ),
    );

    // The build shells out to `vp`; a global Vite+ older than the lockfile's refuses the workspace.
    const localPath = {
      PATH: `${path.join(worktree, "node_modules", ".bin")}:${yield* Config.String("PATH")}`,
    };
    yield* runOrFail("vp", ["install", "--frozen-lockfile"], { cwd: worktree });
    yield* runOrFail("node", ["scripts/update-release-package-versions.ts", version], {
      cwd: worktree,
    });
    yield* runOrFail(
      "node",
      [
        "scripts/build-desktop-artifact.ts",
        "--platform",
        "mac",
        "--target",
        "dmg",
        "--arch",
        "arm64",
        "--build-version",
        version,
        "--signed",
        "--output-dir",
        output,
      ],
      {
        cwd: worktree,
        env: {
          ...localPath,
          // Halo reaches the Mac over Tailscale; blank keys keep T3 Connect out of the build.
          ...haloDesktopReleaseBlankConnectEnv(),
          ...rustPathRemapEnv(home),
          T3CODE_DESKTOP_UPDATE_REPOSITORY: HALO_DESKTOP_UPDATE_REPOSITORY,
          APPLE_API_KEY: keyPath,
          APPLE_API_KEY_ID: keyId,
          APPLE_API_ISSUER: issuerId,
        },
      },
    );

    const files = (yield* fs.readDirectory(output)).filter(
      (name) => /\.(dmg|zip|blockmap)$/.test(name) || name === "latest-mac.yml",
    );
    const dmg = files.find((name) => name.endsWith(".dmg"));
    const feed = yield* fs
      .readFileString(path.join(output, "latest-mac.yml"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (
      !dmg ||
      !files.some((name) => name.endsWith(".zip")) ||
      !feed.includes(`version: ${version}`)
    ) {
      return yield* new HaloDesktopReleaseError({
        message: `The build in ${output} is missing its DMG, ZIP, or ${version} update manifest.`,
      });
    }
    yield* verifyMacApp(path.join(output, dmg), yield* fs.makeTempDirectoryScoped(), home);
    yield* runOrFail(
      "node",
      ["scripts/halo-web-boot-check.ts", "--client-dir", "apps/server/dist/client"],
      { cwd: worktree },
    );

    yield* runOrFail(
      "gh",
      [
        "release",
        "create",
        `v${version}`,
        "--repo",
        HALO_DESKTOP_UPDATE_REPOSITORY,
        "--target",
        source,
        "--title",
        `Halo ${version}`,
        "--notes",
        `Halo desktop ${version} for Apple silicon Macs, built from ${source.slice(0, 12)} with T3 Code ${upstream.version}.`,
        "--latest",
        ...files.map((name) => path.join(output, name)),
      ],
      { cwd: repoRoot },
    );
    const latest = yield* runOrFail(
      "gh",
      [
        "api",
        `repos/${HALO_DESKTOP_UPDATE_REPOSITORY}/releases/latest`,
        "--jq",
        '[.tag_name, (.assets[].name)] | join(" ")',
      ],
      { cwd: repoRoot },
    );
    const [latestTag = "", ...uploaded] = latest.trim().split(" ");
    if (latestTag !== `v${version}`) {
      return yield* new HaloDesktopReleaseError({
        message: `GitHub's latest Halo release is ${latestTag || "missing"}, not v${version}.`,
      });
    }
    const missing = missingReleaseAssets(files, uploaded);
    if (missing.length > 0) {
      return yield* new HaloDesktopReleaseError({
        message: `GitHub's v${version} release is missing ${missing.join(", ")}.`,
      });
    }
    const publishedTag = yield* remoteTagCommit(repoRoot, `v${version}`);
    if (publishedTag !== source) {
      return yield* new HaloDesktopReleaseError({
        message: `Tag v${version} points at ${publishedTag?.slice(0, 12) ?? "nothing"}, not the build's ${source.slice(0, 12)}.`,
      });
    }
    yield* Console.log(
      `Published Halo ${version}; installed apps will offer it on their next check.`,
    );
  }, Effect.scoped),
);

const AscKeys = ["HALO_ASC_KEY_PATH", "HALO_ASC_KEY_ID", "HALO_ASC_ISSUER_ID"] as const;
// Every name public-config.ts reads T3 Connect's Clerk and relay settings from.
const ConnectKeys = [
  "T3CODE_CLERK_PUBLISHABLE_KEY",
  "VITE_CLERK_PUBLISHABLE_KEY",
  "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "T3CODE_CLERK_JWT_TEMPLATE",
  "VITE_CLERK_JWT_TEMPLATE",
  "EXPO_PUBLIC_CLERK_JWT_TEMPLATE",
  "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
  "VITE_CLERK_CLI_OAUTH_CLIENT_ID",
  "T3CODE_RELAY_URL",
  "VITE_T3CODE_RELAY_URL",
  "T3CODE_RELAY_CLIENT_OTLP_TRACES_URL",
  "VITE_RELAY_OTLP_TRACES_URL",
  "T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET",
  "VITE_RELAY_OTLP_TRACES_DATASET",
  "T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN",
  "VITE_RELAY_OTLP_TRACES_TOKEN",
] as const;

export function haloDesktopReleaseBlankConnectEnv(): Record<string, string> {
  return Object.fromEntries(ConnectKeys.map((key) => [key, ""]));
}

if (import.meta.main) {
  // The shell wins; otherwise read the App Store Connect key from the git-ignored repo .env files.
  const repoEnv = loadRepoEnv({ baseEnv: {} });
  const ascFallback = Object.fromEntries(AscKeys.map((key) => [key, repoEnv[key]]));
  Command.run(release, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ConfigProvider.layerAdd(ConfigProvider.fromEnvRecord(ascFallback)),
      ),
    ),
    NodeRuntime.runMain,
  );
}
