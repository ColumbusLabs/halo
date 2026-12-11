// @effect-diagnostics nodeBuiltinImport:off - sizes archive parallelism with node:os.
import * as NodeOS from "node:os";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import Plist from "plist";
import sharp from "sharp";

import {
  HALO_ARCHIVE_NAME,
  HALO_BUNDLE_ID,
  HALO_EXPORT_OPTIONS_NAME,
  HALO_TARGETS,
  HALO_TEAM_ID,
  expectHaloFields,
  haloBinaryUUIDs,
  haloExportOptions,
  readHaloPlist,
  verifyHaloExportOptions,
  verifyHaloSignedBundles,
} from "./halo-testflight-archive.ts";
import {
  assertHaloPodsProject,
  configureHaloReleaseSigning,
  haloReleaseBuildSettings,
  makeXcodeProjectReader,
} from "./lib/halo-testflight-xcode.ts";
import { loadRepoEnv } from "./lib/public-config.ts";

export interface HaloNativeInput {
  readonly repoRoot: string;
  readonly cacheRoot: string;
  readonly source: string;
  readonly version: string;
  readonly build: string;
  readonly releaseDir: string;
}

type BuildVersion = Pick<HaloNativeInput, "version" | "build">;
class HaloNativeError extends Schema.TaggedError<
  HaloNativeError,
  { readonly brand: unique symbol }
>()("HaloNativeError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new HaloNativeError({ message });

export class HaloPodLockChangedError extends Schema.TaggedError<
  HaloPodLockChangedError,
  { readonly brand: unique symbol }
>()("HaloPodLockChangedError", { lock: Schema.String, staged: Schema.String }) {
  override get message(): string {
    return `The native pods changed since apps/mobile/native/ios/Podfile.lock was committed, usually after an upstream sync. A release from a clean main checkout commits the new lock itself; otherwise commit ${this.staged} there.`;
  }
}
const GROUP = `group.${HALO_BUNDLE_ID}`;
const RECEIPT_NAME = "native-archive.json";
const REGISTRY_NAME = "ExpoWidgetsLayoutRegistry";
const LAUNCHER_ICONS = [
  { field: "CFBundleIcons", name: "AppIcon60x60", file: "AppIcon60x60@2x.png" },
  { field: "CFBundleIcons~ipad", name: "AppIcon76x76", file: "AppIcon76x76@2x~ipad.png" },
] as const;
const DEPS_STAMP_NAME = "deps.stamp";
const NATIVE_PROJECT_STAMP_NAME = "native-project.stamp";
const PODS_STAMP_NAME = "pods.stamp";
const PUBLIC_ENV_STAMP_NAME = "public-env.stamp";
const CACHE_LANE_VERSION = 3;
const DEPS_FILTER_VERSION = 1;
const HEX_LANE_PATTERN = /^[a-f0-9]{64}$/;
const NATIVE_INPUTS = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".npmrc",
  ".mise.toml",
  ".gitattributes",
]);
const POD_SPEC_FILE_PATTERN = /(?:^|\/)(?:[^/]+\.podspec|expo-module\.config\.json|package\.json)$/;

export function haloArchiveConcurrency(
  cpuCount: number = NodeOS.availableParallelism(),
  totalMemoryBytes: number = NodeOS.totalmem(),
  overrideJobs?: string,
): { readonly xcodeJobs: number; readonly metroWorkers: number } {
  const cpus = Math.max(1, Math.floor(cpuCount));
  const memoryGiB = totalMemoryBytes / 1024 ** 3;
  const maxDefaultJobs = memoryGiB >= 32 ? 8 : 6;
  const parsedOverride =
    overrideJobs && /^[1-9]\d*$/.test(overrideJobs.trim())
      ? Number.parseInt(overrideJobs.trim(), 10)
      : undefined;
  const xcodeJobs = parsedOverride ?? Math.max(2, Math.min(cpus - 2, maxDefaultJobs));
  const metroWorkers = Math.max(2, Math.min(Math.floor(cpus / 2), 4));
  return { xcodeJobs, metroWorkers };
}

/**
 * Splits `git ls-tree -r -z` lines into narrow incremental stamps so JS edits, Swift edits,
 * module file additions, and dependency updates each invalidate only the stage they affect.
 */
export function classifyHaloNativeStamps(treeLines: ReadonlyArray<string>): {
  readonly depsInputs: ReadonlyArray<string>;
  readonly nativeProjectInputs: ReadonlyArray<string>;
  readonly podsInputs: ReadonlyArray<string>;
} {
  const depsInputs: string[] = [];
  const nativeProjectInputs: string[] = [];
  const modulePodInputs: string[] = [];
  for (const line of treeLines) {
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const name = line.slice(tab + 1);
    if (
      NATIVE_INPUTS.has(name) ||
      name.startsWith("patches/") ||
      name === "apps/mobile/package.json" ||
      name.startsWith("apps/mobile/deps/") ||
      /^apps\/mobile\/modules\/[^/]+\/package\.json$/.test(name) ||
      /^packages\/[^/]+\/package\.json$/.test(name)
    ) {
      depsInputs.push(line);
    }
    if (name.startsWith("apps/mobile/native/ios/")) {
      nativeProjectInputs.push(line);
    }
    if (name.startsWith("apps/mobile/modules/")) {
      // Editing an existing Swift/ObjC file does not change Pods.xcodeproj; adding, removing, or
      // renaming files (or editing a podspec/module manifest) requires `pod install`.
      modulePodInputs.push(POD_SPEC_FILE_PATTERN.test(name) ? line : name);
    }
  }
  return {
    depsInputs,
    nativeProjectInputs,
    podsInputs: [...depsInputs, ...nativeProjectInputs, ...modulePodInputs],
  };
}

/** Removes superseded 64-hex toolchain lanes in `cacheRoot` that are not locked by another build. */
export const pruneStaleCacheLanes = Effect.fn("haloNative.pruneStaleCacheLanes")(function* (
  cacheRoot: string,
  activeLaneKey: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(cacheRoot).pipe(Effect.orElseSucceed(() => []));
  let removed = 0;
  for (const entry of entries) {
    if (entry === activeLaneKey || !HEX_LANE_PATTERN.test(entry)) continue;
    const candidate = path.join(cacheRoot, entry);
    const stat = yield* fs.stat(candidate).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "Directory") continue;
    if (yield* fs.exists(path.join(candidate, "native.lock"))) continue;
    yield* fs.remove(candidate, { recursive: true, force: true }).pipe(Effect.ignore);
    removed += 1;
  }
  if (removed > 0) {
    yield* Console.log(
      `Pruned ${removed} superseded Halo TestFlight cache ${removed === 1 ? "lane" : "lanes"}.`,
    );
  }
  return removed;
});
const HOST_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "DEVELOPER_DIR"];
const PUBLIC_KEYS = [
  "T3CODE_CLERK_PUBLISHABLE_KEY",
  "VITE_CLERK_PUBLISHABLE_KEY",
  "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "T3CODE_CLERK_JWT_TEMPLATE",
  "VITE_CLERK_JWT_TEMPLATE",
  "EXPO_PUBLIC_CLERK_JWT_TEMPLATE",
  "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
  "VITE_CLERK_CLI_OAUTH_CLIENT_ID",
  "EXPO_PUBLIC_CLERK_OAUTH_CLIENT_ID",
  "T3CODE_RELAY_URL",
  "VITE_T3CODE_RELAY_URL",
  "EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID",
  "EXPO_PUBLIC_CLERK_GOOGLE_ANDROID_CLIENT_ID",
  "EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME",
  "EXPO_PUBLIC_MARKETING_SITE_URL",
  "T3CODE_MOBILE_OTLP_TRACES_URL",
  "T3CODE_MOBILE_OTLP_TRACES_DATASET",
  "T3CODE_MOBILE_OTLP_TRACES_TOKEN",
  "EXPO_PUBLIC_OTLP_TRACES_URL",
  "EXPO_PUBLIC_OTLP_TRACES_DATASET",
  "EXPO_PUBLIC_OTLP_TRACES_TOKEN",
];

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(Json);
const decodeJson = Schema.decodeEffect(Json);
const json = (value: string, label: string) =>
  decodeJson(value).pipe(Effect.mapError(() => failure(`Invalid ${label}.`)));

const hash = Effect.fn("haloNative.hash")(function* (
  algorithm: "SHA-1" | "SHA-256",
  data: Uint8Array<ArrayBuffer>,
) {
  return yield* Effect.promise(() => crypto.subtle.digest(algorithm, data)).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  );
});

const readConfig = (keys: readonly string[]) =>
  Effect.forEach(keys, (key) =>
    Config.option(Config.String(key)).pipe(
      Effect.map((value) => [key, Option.getOrUndefined(value)] as const),
    ),
  ).pipe(Effect.map((entries) => Object.fromEntries<string | undefined>(entries)));

const read = Effect.fn("haloNative.readCommand")(function* (
  program: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(ChildProcess.make(program, args, options));
  const [output, code] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(Stream.drainFork(child.stdout, child.stderr))),
      child.exitCode,
    ],
    { concurrency: 2 },
  );
  if (code !== 0) return yield* failure(`${program} exited with status ${code}.`);
  return output;
}, Effect.scoped);

const run = Effect.fn("haloNative.runCommand")(function* (
  label: string,
  program: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const status = yield* spawner.exitCode(
    ChildProcess.make(program, args, { stdout: "inherit", stderr: "inherit", ...options }),
  );
  if (status !== 0) return yield* failure(`${label} exited with status ${status}.`);
});

export const assertNativeHaloPlist = (
  target: (typeof HALO_TARGETS)[number]["target"],
  fields: Record<string, unknown>,
) => {
  switch (target) {
    case "Halo":
      return expectHaloFields("Native Halo plist", fields, {
        CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
        CFBundleShortVersionString: "$(MARKETING_VERSION)",
        CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
      });
    case "ExpoWidgetsTarget":
      return expectHaloFields("Native widget plist", fields, {
        CFBundleShortVersionString: "$(MARKETING_VERSION)",
        CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
        ExpoWidgetsAppGroupIdentifier: GROUP,
      }).pipe(
        Effect.andThen(
          expectHaloFields("Native widget extension", object(fields.NSExtension), {
            NSExtensionPointIdentifier: "com.apple.widgetkit-extension",
          }),
        ),
      );
    case "expo-sharing-extension":
      return expectHaloFields("Native sharing plist", fields, {
        CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
        CFBundleShortVersionString: "$(MARKETING_VERSION)",
        CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
        AppGroupId: GROUP,
        MainTargetUrlScheme: "halo",
      }).pipe(
        Effect.andThen(
          expectHaloFields("Native share extension", object(fields.NSExtension), {
            NSExtensionPointIdentifier: "com.apple.share-services",
          }),
        ),
      );
  }
};

export const canonicalWidgetImports = Effect.fn("haloNative.canonicalWidgetImports")(function* (
  app: string,
  registry: unknown,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const entries = object(registry).widgets;
  if (!Array.isArray(entries) || entries.length === 0) {
    return yield* failure("The generated iOS widget registry has no layout imports.");
  }
  return yield* Effect.forEach(entries, (entry) =>
    Effect.gen(function* () {
      const { name, initialLayout } = object(entry);
      if (typeof name !== "string" || typeof initialLayout !== "string") {
        return yield* failure("The generated iOS widget registry has an invalid entry.");
      }
      const expected = path.resolve(app, initialLayout);
      const physical = yield* fs.realPath(expected);
      if (physical !== expected || !physical.startsWith(`${app}${path.sep}`)) {
        return yield* failure(
          `The ${name} widget import must use its physical path inside ${app}; got ${expected}.`,
        );
      }
      return { name, initialLayout: physical };
    }),
  );
});

const inspectProvision = Effect.fn("haloNative.inspectProvision")(function* (
  file: string,
  target: (typeof HALO_TARGETS)[number],
) {
  const now = yield* Clock.currentTimeMillis;
  const content = yield* read("/usr/bin/security", ["cms", "-D", "-i", file]);
  const profile = object(Plist.parse(content));
  const entitlements = object(profile.Entitlements);
  const certificates = Array.isArray(profile.DeveloperCertificates)
    ? profile.DeveloperCertificates
    : [];
  if (
    profile.Name !== target.profile ||
    !Array.isArray(profile.TeamIdentifier) ||
    !profile.TeamIdentifier.includes(HALO_TEAM_ID) ||
    !(profile.ExpirationDate instanceof Date) ||
    profile.ExpirationDate.getTime() <= now ||
    profile.ProvisionedDevices !== undefined ||
    profile.ProvisionsAllDevices === true ||
    entitlements["application-identifier"] !== `${HALO_TEAM_ID}.${target.id}` ||
    entitlements["com.apple.developer.team-identifier"] !== HALO_TEAM_ID ||
    entitlements["get-task-allow"] !== false ||
    !Array.isArray(entitlements["com.apple.security.application-groups"]) ||
    !entitlements["com.apple.security.application-groups"].includes(GROUP) ||
    (target.id === HALO_BUNDLE_ID && entitlements["aps-environment"] !== "production")
  ) {
    return yield* failure(`Invalid or expired App Store provisioning profile for ${target.id}.`);
  }
  const certificateHashes = yield* Effect.forEach(
    certificates.filter(
      (certificate): certificate is Uint8Array => certificate instanceof Uint8Array,
    ),
    (certificate) => hash("SHA-1", Uint8Array.from(certificate)),
  );
  return certificateHashes.map((fingerprint) => fingerprint.toUpperCase());
});

export function parseAppleDistributionIdentities(output: string): string[] {
  return Array.from(
    new Set(
      output
        .split("\n")
        .flatMap(
          (line) => /^\s*\d+\)\s+([A-F0-9]{40})\s+"Apple Distribution:/.exec(line)?.[1] ?? [],
        ),
    ),
  );
}

const signingCertificate = Effect.fn("haloNative.signingCertificate")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const identities = parseAppleDistributionIdentities(
    yield* read("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]),
  );
  if (identities.length === 0)
    return yield* failure(
      "No valid Apple Distribution identity is available in the local keychain.",
    );
  const locations = [
    "Library/Developer/Xcode/UserData/Provisioning Profiles",
    "Library/MobileDevice/Provisioning Profiles",
  ];
  const profiles = (yield* Effect.forEach(locations, (subdirectory) =>
    Effect.gen(function* () {
      const directory = path.join(home, subdirectory);
      if (!(yield* fs.exists(directory))) return [];
      return (yield* fs.readDirectory(directory))
        .filter((name) => name.endsWith(".mobileprovision"))
        .map((name) => path.join(directory, name));
    }),
  )).flat();

  let candidates = identities;
  for (const target of HALO_TARGETS) {
    const fingerprints = new Set(
      (yield* Effect.forEach(profiles, (profile) =>
        inspectProvision(profile, target).pipe(Effect.orElseSucceed(() => [])),
      )).flat(),
    );
    if (fingerprints.size === 0)
      return yield* failure(`Install the active ${target.profile} provisioning profile.`);
    candidates = candidates.filter((fingerprint) => fingerprints.has(fingerprint));
  }
  if (candidates.length !== 1) {
    return yield* failure(
      "The three Halo App Store profiles must share one valid Apple Distribution signing identity.",
    );
  }
  return candidates[0]!;
});

const validateSource = Effect.fn("haloNative.validateSource")(function* (input: HaloNativeInput) {
  if (!/^[0-9a-f]{40}$/.test(input.source))
    return yield* failure("Expected a full Git commit SHA for Halo's release source.");
  if (!/^\d+\.\d+\.\d+$/.test(input.version) || !/^[1-9]\d*$/.test(input.build)) {
    return yield* failure("The Halo release requires an app version and positive build number.");
  }
  const fs = yield* FileSystem.FileSystem;
  const repo = yield* fs.realPath(input.repoRoot);
  const resolved = (yield* read("git", ["rev-parse", "--verify", `${input.source}^{commit}`], {
    cwd: repo,
  })).trim();
  if (resolved !== input.source)
    return yield* failure("The release source did not resolve to the expected Git commit.");
  return repo;
});

const prepareContext = Effect.fn("haloNative.prepareContext")(function* (input: HaloNativeInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* validateSource(input);
  const host = yield* readConfig(HOST_KEYS);
  if (!host.HOME || !host.PATH)
    return yield* failure("HOME and PATH are required for the local iOS signing tools.");
  const publicConfig = yield* readConfig(PUBLIC_KEYS);
  const repoEnv = yield* Effect.try({
    try: () =>
      loadRepoEnv({
        baseEnv: Object.fromEntries(
          Object.entries(publicConfig).filter(([, value]) => value !== undefined),
        ),
        repoRoot: repo,
      }),
    catch: () => failure("Could not read Halo's local public build configuration."),
  });
  const publicEnv = Object.fromEntries(PUBLIC_KEYS.map((name) => [name, repoEnv[name]]));
  const overrideJobs = yield* Config.option(Config.String("HALO_TESTFLIGHT_XCODE_JOBS"));
  const concurrency = haloArchiveConcurrency(
    NodeOS.availableParallelism(),
    NodeOS.totalmem(),
    Option.getOrUndefined(overrideJobs),
  );
  const env = {
    ...host,
    // CocoaPods fails on a non-UTF-8 locale.
    LANG: host.LANG?.toUpperCase().includes("UTF-8") ? host.LANG : "en_US.UTF-8",
    ...publicEnv,
    APP_VARIANT: "production",
    T3CODE_IOS_PERSONAL_TEAM: "0",
    EXPO_NO_DOTENV: "1",
    EXPO_NO_TELEMETRY: "1",
    NODE_ENV: "production",
    FORCE_BUNDLING: "1",
    EXTRA_PACKAGER_ARGS: `--max-workers ${concurrency.metroWorkers}`,
    MOBILE_VERSION_POLICY: "appVersion",
    T3CODE_MOBILE_VERSION: input.version,
    HALO_IOS_BUILD_NUMBER: input.build,
  };
  const [gitDir, node, nodeVersion, xcode, sdk, podVersion, pnpmVersion, inputs] =
    yield* Effect.all(
      [
        read("git", ["rev-parse", "--absolute-git-dir"], { cwd: repo }),
        read("node", ["-p", "process.execPath"], { env }),
        read("node", ["--version"], { env }),
        read("/usr/bin/xcodebuild", ["-version"], { env }),
        read("/usr/bin/xcrun", ["--sdk", "iphoneos", "--show-sdk-build-version"], { env }),
        read("pod", ["--version"], { env }),
        read("pnpm", ["--version"], { cwd: repo, env }),
        read("git", ["ls-tree", "-r", "-z", input.source], { cwd: repo }),
      ],
      { concurrency: "unbounded" },
    );
  const stampBuckets = classifyHaloNativeStamps(inputs.split("\0").filter(Boolean));
  const [key, depsStamp, nativeProjectStamp, podsStamp, publicEnvStamp] = yield* Effect.all(
    [
      // Reuse one incremental lane per toolchain so dependency or native edits stay bounded to
      // a single directory instead of multiplying 11 GB caches across commits.
      hash(
        "SHA-256",
        new TextEncoder().encode(
          yield* encodeJson([
            CACHE_LANE_VERSION,
            node.trim(),
            nodeVersion.trim(),
            xcode.trim(),
            sdk.trim(),
            podVersion.trim(),
            pnpmVersion.trim(),
            host.DEVELOPER_DIR,
          ]),
        ),
      ),
      hash(
        "SHA-256",
        new TextEncoder().encode(yield* encodeJson([DEPS_FILTER_VERSION, stampBuckets.depsInputs])),
      ),
      hash(
        "SHA-256",
        new TextEncoder().encode(yield* encodeJson(stampBuckets.nativeProjectInputs)),
      ),
      hash("SHA-256", new TextEncoder().encode(yield* encodeJson(stampBuckets.podsInputs))),
      hash("SHA-256", new TextEncoder().encode(yield* encodeJson(publicEnv))),
    ],
    { concurrency: "unbounded" },
  );
  yield* fs.makeDirectory(input.cacheRoot, { recursive: true, mode: 0o700 });
  const cache = yield* fs.realPath(input.cacheRoot);
  const lane = path.join(cache, key);
  yield* fs.makeDirectory(lane, { recursive: true, mode: 0o700 });
  yield* pruneStaleCacheLanes(cache, key);
  const certificate = yield* signingCertificate(host.HOME);
  return {
    lane,
    gitDir: gitDir.trim(),
    env,
    node: node.trim(),
    pnpmVersion: pnpmVersion.trim(),
    certificate,
    concurrency,
    stamps: {
      deps: depsStamp,
      nativeProject: nativeProjectStamp,
      pods: podsStamp,
      publicEnv: publicEnvStamp,
    },
    source: path.join(lane, "source"),
  };
});

type NativeContext = Effect.Success<ReturnType<typeof prepareContext>>;

const withCacheLock = Effect.fn("haloNative.withCacheLock")(function* <A, E, R>(
  lane: string,
  work: Effect.Effect<A, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = path.join(lane, "native.lock");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.acquireUseRelease(
    Effect.gen(function* () {
      const code = yield* spawner.exitCode(
        ChildProcess.make("/usr/bin/shlock", ["-f", lock, "-p", String(process.pid)]),
      );
      if (code !== 0) return yield* failure(`Another Halo native build owns ${lock}.`);
    }),
    () => work,
    () => fs.remove(lock).pipe(Effect.orDie),
  );
});

const validateNativeProject = Effect.fn("haloNative.validateNativeProject")(function* (
  ios: string,
) {
  const path = yield* Path.Path;
  for (const { target } of HALO_TARGETS) {
    const file = path.join(ios, target, "Info.plist");
    yield* assertNativeHaloPlist(target, yield* readHaloPlist(file));
  }
});

// These local podspecs include the physical checkout path in their checksum.
export function matchesHaloPodLock(committed: string, installed: string): boolean {
  const normalize = (text: string) =>
    text.replace(/^SPEC CHECKSUMS:\n(?: {2}[^\n]+\n)+/m, (section) =>
      section.replace(/^ {2}(?:EXConstants|EXUpdates|ExpoWidgets): [a-f0-9]+\n/gm, ""),
    );
  return normalize(committed) === normalize(installed);
}

const stageProject = Effect.fn("haloNative.stageProject")(function* (
  input: HaloNativeInput,
  ctx: NativeContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const app = path.join(ctx.source, "apps", "mobile");
  const ios = path.join(app, "ios");
  const workspace = path.join(ios, "Halo.xcworkspace");
  const pbxproj = path.join(ios, "Halo.xcodeproj", "project.pbxproj");
  const projectSource = path.join(app, "native", "ios");
  yield* fs.makeDirectory(ctx.source, { recursive: true });
  if ((yield* fs.realPath(ctx.source)) !== ctx.source)
    return yield* failure("The native source cache path changed; use a physical source directory.");
  const git = [
    "--git-dir",
    ctx.gitDir,
    "--work-tree",
    ctx.source,
    "-c",
    "core.sparseCheckout=false",
    "-c",
    "core.sparseCheckoutCone=false",
    "-c",
    "core.splitIndex=false",
    "-c",
    "core.fsmonitor=false",
  ];
  const gitOptions = {
    cwd: ctx.source,
    env: { ...ctx.env, GIT_INDEX_FILE: path.join(ctx.lane, "source.index") },
  };
  yield* run(
    "Materializing exact Halo source",
    "git",
    [...git, "read-tree", "--reset", "-u", input.source],
    gitOptions,
  );
  yield* run(
    "Checking materialized Halo source",
    "git",
    [...git, "diff", "--no-ext-diff", "--quiet", input.source, "--"],
    gitOptions,
  );

  const nativeProject = path.join(projectSource, "Halo.xcodeproj", "project.pbxproj");
  if (!(yield* fs.exists(nativeProject))) {
    return yield* failure(
      "The selected source has no checked-in production iOS project. Choose a source from the native release branch.",
    );
  }

  const readStamp = (name: string) =>
    fs.readFileString(path.join(ctx.lane, name)).pipe(
      Effect.map((value) => value.trim()),
      Effect.orElseSucceed(() => ""),
    );
  const writeStamp = (name: string, value: string) =>
    fs.writeFileString(path.join(ctx.lane, name), `${value}\n`);

  const modules = path.join(ctx.source, "node_modules");
  const [installed, savedDepsStamp] = yield* Effect.all([
    Effect.all([
      fs.exists(path.join(app, "node_modules", "react-native", "scripts", "react_native_pods.rb")),
      fs.exists(path.join(modules, "vite-plus", "package.json")),
      fs.exists(path.join(modules, ".modules.yaml")),
      fs.exists(path.join(modules, ".pnpm", "lock.yaml")),
    ]),
    readStamp(DEPS_STAMP_NAME),
  ]);
  if (!installed.every(Boolean) || savedDepsStamp !== ctx.stamps.deps) {
    const rootManifest = object(
      yield* json(
        yield* fs.readFileString(path.join(ctx.source, "package.json")),
        "Halo workspace manifest",
      ),
    );
    if (rootManifest.packageManager !== `pnpm@${ctx.pnpmVersion}`) {
      return yield* failure(
        `Use ${String(rootManifest.packageManager)} to install the locked Halo dependencies; pnpm reported ${ctx.pnpmVersion}.`,
      );
    }
    yield* run(
      "Installing locked Halo mobile dependencies",
      "pnpm",
      [
        "install",
        "--filter",
        "@t3tools/mobile...",
        "--filter",
        "@t3tools/monorepo",
        "--frozen-lockfile",
        "--prefer-offline",
        "--prod=false",
      ],
      { cwd: ctx.source, env: { ...ctx.env, CI: "true", NODE_ENV: undefined } },
    );
    yield* writeStamp(DEPS_STAMP_NAME, ctx.stamps.deps);
  }

  const savedPublicEnvStamp = yield* readStamp(PUBLIC_ENV_STAMP_NAME);
  const extraPackagerArgs =
    savedPublicEnvStamp && savedPublicEnvStamp !== ctx.stamps.publicEnv
      ? `${ctx.env.EXTRA_PACKAGER_ARGS} --reset-cache`
      : ctx.env.EXTRA_PACKAGER_ARGS;
  const env = {
    ...ctx.env,
    EXTRA_PACKAGER_ARGS: extraPackagerArgs,
    NODE_BINARY: ctx.node,
    PROJECT_ROOT: app,
  };
  const readProject = yield* Effect.try({
    try: () => makeXcodeProjectReader(path.join(app, "package.json")),
    catch: () => failure("Could not load the staged Expo Xcode project parser."),
  });
  const parseProject = (file: string) =>
    Effect.try({
      try: () => readProject(file),
      catch: () => failure(`Could not read the generated Xcode project at ${file}.`),
    });
  const appProject = parseProject(pbxproj).pipe(
    Effect.tap((project) =>
      Effect.try({
        try: () => haloReleaseBuildSettings(project, HALO_TARGETS),
        catch: (cause) =>
          failure(`Could not validate the generated Halo project. ${String(cause)}`),
      }),
    ),
  );
  const podfile = path.join(ios, "Podfile");
  const [ready, savedNativeProjectStamp] = yield* Effect.all([
    Effect.gen(function* () {
      yield* validateNativeProject(ios);
      yield* fs.readFileString(podfile);
      return yield* appProject;
    }).pipe(Effect.option),
    readStamp(NATIVE_PROJECT_STAMP_NAME),
  ]);
  let refreshedNativeProject = false;
  if (Option.isNone(ready) || savedNativeProjectStamp !== ctx.stamps.nativeProject) {
    yield* Console.log("Staging Halo’s checked-in production iOS project.");
    yield* fs.copy(projectSource, ios, { overwrite: true });
    yield* validateNativeProject(ios);
    yield* appProject;
    yield* writeStamp(NATIVE_PROJECT_STAMP_NAME, ctx.stamps.nativeProject);
    refreshedNativeProject = true;
  }

  const registryPath = path.join(ios, "ExpoWidgetsTarget", `${REGISTRY_NAME}.config.json`);
  const entries = yield* canonicalWidgetImports(
    app,
    yield* json(yield* fs.readFileString(registryPath), "Expo widget layout registry"),
  );
  yield* fs.writeFileString(registryPath, `${yield* encodeJson({ widgets: entries })}\n`);
  const expoPlist = path.join(ios, "Halo", "Supporting", "Expo.plist");
  yield* expectHaloFields("Halo Expo configuration", yield* readHaloPlist(expoPlist), {
    EXUpdatesEnabled: false,
  });
  yield* run("Setting the bundled Halo runtime version", "/usr/bin/plutil", [
    "-replace",
    "EXUpdatesRuntimeVersion",
    "-string",
    input.version,
    expoPlist,
  ]);
  const podProject = path.join(ios, "Pods", "Pods.xcodeproj", "project.pbxproj");
  const configPods = parseProject(podProject).pipe(
    Effect.flatMap((pods) =>
      Effect.try({
        try: () => assertHaloPodsProject(pods),
        catch: (cause) => failure(`Invalid Halo Pods project. ${String(cause)}`),
      }),
    ),
  );
  const checkPods = Effect.gen(function* () {
    const workspaceData = yield* fs.readFileString(
      path.join(workspace, "contents.xcworkspacedata"),
    );
    const lock = yield* fs.readFileString(path.join(ios, "Podfile.lock"));
    const installedLock = yield* fs.readFileString(path.join(ios, "Pods", "Manifest.lock"));
    const committedLock = yield* fs.readFileString(path.join(projectSource, "Podfile.lock"));
    if (!matchesHaloPodLock(committedLock, lock)) {
      const staged = path.join(input.releaseDir, "Podfile.lock");
      yield* fs.writeFileString(staged, lock);
      return yield* new HaloPodLockChangedError({ lock, staged });
    }
    if (lock !== installedLock || !workspaceData.includes("Pods/Pods.xcodeproj")) {
      return yield* failure("The generated Halo CocoaPods workspace or install lock is stale.");
    }
    yield* configPods;
  });
  yield* fs.writeFileString(
    path.join(ios, ".xcode.env.local"),
    `export NODE_BINARY='${ctx.node.replaceAll("'", "'\\''")}'\n`,
  );
  const savedPodsStamp = yield* readStamp(PODS_STAMP_NAME);
  if (
    refreshedNativeProject ||
    savedPodsStamp !== ctx.stamps.pods ||
    !(yield* checkPods.pipe(Effect.isSuccess))
  ) {
    // CocoaPods cannot repair an unreadable Pods project while its corrupt file exists.
    if (!(yield* parseProject(podProject).pipe(Effect.isSuccess))) {
      yield* fs.remove(podProject, { force: true });
    }
    yield* run("Preparing Xcode CocoaPods", "pod", ["install", "--no-repo-update"], {
      cwd: ios,
      env,
    }).pipe(
      Effect.catch(() =>
        run("Preparing Xcode CocoaPods (updating specs)", "pod", ["install"], { cwd: ios, env }),
      ),
    );
    yield* checkPods;
    yield* writeStamp(PODS_STAMP_NAME, ctx.stamps.pods);
  }
  const entitlementPath = path.join(ios, "Halo", "Halo.entitlements");
  yield* run("Setting production APNs for Halo", "/usr/bin/plutil", [
    "-replace",
    "aps-environment",
    "-string",
    "production",
    entitlementPath,
  ]);
  const project = yield* appProject;
  const signedProject = yield* Effect.try({
    try: () =>
      configureHaloReleaseSigning(project, HALO_TARGETS, {
        ...input,
        team: HALO_TEAM_ID,
        certificate: ctx.certificate,
      }),
    catch: (cause) => failure(`Could not configure manual signing for Halo. ${String(cause)}`),
  });
  if (signedProject !== (yield* fs.readFileString(pbxproj))) {
    yield* fs.writeFileString(pbxproj, signedProject);
  }
  yield* run(
    "Checking staged Halo source",
    "git",
    [...git, "diff", "--no-ext-diff", "--quiet", input.source, "--"],
    gitOptions,
  );
  return { app, env, workspace, entries };
}, Effect.scoped);

export const prepareHaloNative = Effect.fn("haloNative.prepare")(function* (
  input: HaloNativeInput,
) {
  const ctx = yield* prepareContext(input);
  const stage = yield* withCacheLock(ctx.lane, stageProject(input, ctx));
  yield* Console.log(
    `Prepared native Halo iOS targets for ${input.version} (${input.build}).\n${stage.workspace}`,
  );
});

const launcherIconHashes = Effect.fn("haloNative.launcherIconHashes")(function* (
  directory: string,
  info: Record<string, unknown>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* Effect.forEach(LAUNCHER_ICONS, ({ field, name, file }) =>
    Effect.gen(function* () {
      const primary = object(object(info[field]).CFBundlePrimaryIcon);
      const files = primary.CFBundleIconFiles;
      if (
        primary.CFBundleIconName !== "AppIcon" ||
        !Array.isArray(files) ||
        !files.includes(name)
      ) {
        return yield* failure(`The ${field} plist entry is missing the primary Halo icon.`);
      }
      return [
        file,
        yield* hash("SHA-256", Uint8Array.from(yield* fs.readFile(path.join(directory, file)))),
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
});

export const verifyArchivedHaloLauncherHashes = Effect.fn("haloNative.verifyArchivedIconHashes")(
  function* (app: string, expected: Record<string, unknown>) {
    const path = yield* Path.Path;
    const expectedHashes: Record<string, string> = {};
    for (const { file } of LAUNCHER_ICONS) {
      const value = expected[file];
      if (typeof value !== "string" || value.length === 0) {
        return yield* failure(`The Halo archive receipt is missing the expected ${file} hash.`);
      }
      expectedHashes[file] = value;
    }
    const actual = yield* launcherIconHashes(
      app,
      yield* readHaloPlist(path.join(app, "Info.plist")),
    );
    yield* expectHaloFields("Archived Halo launcher artwork", actual, expectedHashes);
  },
);

export const verifyHaloArchiveLauncherIcons = Effect.fn("haloNative.verifyLauncherIcons")(
  function* (app: string, archive: string, env?: ChildProcess.CommandOptions["env"]) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const ios = path.join(app, "ios");
    const catalog = path.join(ios, "Halo", "Images.xcassets");
    const exactLogo = path.join(app, "assets", "halo", "icon.png");
    const stagedLogo = path.join(catalog, "AppIcon.appiconset", "App-Icon-1024x1024@1x.png");
    const icons = yield* Effect.tryPromise({
      try: () =>
        Promise.all(
          [exactLogo, stagedLogo].map((file) =>
            sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
          ),
        ),
      catch: () => failure("Could not read the committed and generated Halo app icons."),
    });
    const [source, staged] = icons;
    if (
      !source ||
      !staged ||
      source.info.width !== staged.info.width ||
      source.info.height !== staged.info.height ||
      !source.data.equals(staged.data)
    ) {
      return yield* failure(
        "The staged Expo launcher icon does not match the committed Halo artwork.",
      );
    }
    const archivedApp = path.join(archive, "Products", "Applications", "Halo.app");
    const archivedInfo = yield* readHaloPlist(path.join(archivedApp, "Info.plist"));
    const minOS = archivedInfo.MinimumOSVersion;
    if (typeof minOS !== "string")
      return yield* failure("The archived Halo plist has no minimum iOS version.");
    const rendered = yield* fs.makeTempDirectoryScoped({ prefix: "halo-launcher-icons-" });
    const renderedPlist = path.join(rendered, "Info.plist");
    yield* run(
      "Rendering the expected iPhone and iPad icons",
      "/usr/bin/xcrun",
      [
        "--sdk",
        "iphoneos",
        "actool",
        catalog,
        "--compile",
        rendered,
        "--output-partial-info-plist",
        renderedPlist,
        "--app-icon",
        "AppIcon",
        "--compress-pngs",
        "--enable-on-demand-resources",
        "YES",
        "--development-region",
        "en",
        "--target-device",
        "iphone",
        "--target-device",
        "ipad",
        "--minimum-deployment-target",
        minOS,
        "--platform",
        "iphoneos",
      ],
      { env, stdout: "ignore" },
    );
    const expected = yield* launcherIconHashes(rendered, yield* readHaloPlist(renderedPlist));
    yield* verifyArchivedHaloLauncherHashes(archivedApp, expected);
    return expected;
  },
  Effect.scoped,
);

const verifyArchive = Effect.fn("haloNative.verifyArchive")(function* (
  archive: string,
  input: BuildVersion,
  certificate: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const signedBundles = yield* verifyHaloSignedBundles(archive, input);
  const { products, app } = signedBundles;
  const signingScratch = yield* fs.makeTempDirectoryScoped({ prefix: "halo-signing-" });
  for (const target of HALO_TARGETS) {
    const bundle = path.join(products, target.product);
    const profiles = yield* inspectProvision(path.join(bundle, "embedded.mobileprovision"), target);
    if (!profiles.includes(certificate))
      return yield* failure(
        `The ${target.id} provisioning profile does not allow the selected signing certificate.`,
      );
    const prefix = path.join(signingScratch, `${target.target}-cert`);
    yield* run(
      `Checking ${target.target} signing certificate`,
      "/usr/bin/codesign",
      ["--display", `--extract-certificates=${prefix}`, bundle],
      { stderr: "ignore" },
    );
    const leaf = (yield* hash(
      "SHA-1",
      Uint8Array.from(yield* fs.readFile(`${prefix}0`)),
    )).toUpperCase();
    if (leaf !== certificate)
      return yield* failure(`The ${target.id} archive used a different signing certificate.`);
    const signed = object(
      Plist.parse(
        yield* read("/usr/bin/codesign", ["--display", "--entitlements", "-", "--xml", bundle]),
      ),
    );
    yield* expectHaloFields(`Signed ${target.target} entitlements`, signed, {
      "application-identifier": `${HALO_TEAM_ID}.${target.id}`,
      "com.apple.developer.team-identifier": HALO_TEAM_ID,
      "get-task-allow": false,
      ...(target.id === HALO_BUNDLE_ID ? { "aps-environment": "production" } : {}),
    });
    const groups = signed["com.apple.security.application-groups"];
    if (!Array.isArray(groups) || !groups.includes(GROUP))
      return yield* failure(`The ${target.id} archive has no Halo App Group entitlement.`);
  }
  yield* expectHaloFields(
    "Archived Halo Expo configuration",
    yield* readHaloPlist(path.join(app, "Expo.plist")),
    {
      EXUpdatesEnabled: false,
      EXUpdatesRuntimeVersion: input.version,
    },
  );
  const bundleFile = yield* fs.open(path.join(app, "main.jsbundle"));
  const magic = yield* bundleFile.readAlloc(8);
  if (Option.getOrUndefined(magic)?.toHex() !== "c61fbc03c103191f") {
    return yield* failure("The archived Halo app has no compiled Hermes JS bundle.");
  }
  const widget = path.join(products, HALO_TARGETS[1].product);
  const widgetBundle = path.join(widget, "ExpoWidgets.bundle");
  const widgetRuntime = yield* fs.stat(path.join(widgetBundle, "ExpoWidgets.bundle"));
  const widgetLayouts = object(
    yield* json(
      yield* fs.readFileString(path.join(widgetBundle, `${REGISTRY_NAME}.json`)),
      "archived widget layout registry",
    ),
  );
  if (widgetRuntime.size === 0n || Object.keys(object(widgetLayouts.widgets)).length === 0) {
    return yield* failure("The archived widget is missing its runtime or initial layouts.");
  }
  const assetInfo = yield* json(
    yield* read("/usr/bin/xcrun", [
      "--sdk",
      "iphoneos",
      "assetutil",
      "--info",
      path.join(widget, "Assets.car"),
    ]),
    "compiled widget asset catalog",
  );
  if (!Array.isArray(assetInfo) || !assetInfo.some((asset) => object(asset).Name === "T3Mark")) {
    return yield* failure(
      "The compiled widget asset catalog does not contain the Halo logo (T3Mark).",
    );
  }
  return signedBundles;
}, Effect.scoped);

// The prebuilt iOS pods ship their device symbols as separate Maven artifacts.
const runtimeSymbols = [
  ["React", "React-Core-prebuilt", "reactnative-core"],
  ["ReactNativeDependencies", "ReactNativeDependencies", "reactnative-dependencies"],
  ["hermesvm", "hermes-engine", "hermes-framework"],
] as const;

const installHaloRuntimeSymbols = Effect.fn("haloNative.installRuntimeSymbols")(function* (
  archive: string,
  podLock: string,
  cache: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const app = path.join(archive, "Products", "Applications", "Halo.app", "Frameworks");
  for (const [name, pod, artifact] of runtimeSymbols) {
    const framework = name + ".framework";
    const binary = path.join(app, framework, name);
    const bundle = framework + ".dSYM";
    const destination = path.join(archive, "dSYMs", bundle);
    if (!(yield* fs.exists(binary)) || (yield* fs.exists(destination))) continue;
    const version = new RegExp(`^  - ${pod} \\(([0-9.]+)\\)`, "m").exec(podLock)?.[1];
    if (!version)
      return yield* failure(`Cannot identify the installed ${pod} version for symbol download.`);
    const [uuid] = yield* haloBinaryUUIDs(binary);
    const cached = path.join(cache, uuid + "-" + bundle);
    if (!(yield* fs.exists(cached))) {
      const hermes = name === "hermesvm";
      const group = hermes ? "hermes" : "react";
      const module = hermes ? "hermes-ios" : "react-native-artifacts";
      const url = `https://repo.maven.apache.org/maven2/com/facebook/${group}/${module}/${version}/${module}-${version}-${artifact}-dSYM-release.tar.gz`;
      const temp = yield* fs.makeTempDirectoryScoped({ directory: cache, prefix: "symbols-" });
      const tarball = path.join(temp, "symbols.tar.gz");
      const slice = hermes ? "iphoneos" : "ios-arm64";
      yield* run(`Downloading ${name} ${version} symbols`, "/usr/bin/curl", [
        "-q",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--silent",
        "--show-error",
        "--retry",
        "3",
        "--max-time",
        "300",
        "--output",
        tarball,
        url,
      ]);
      yield* run(`Extracting ${name} symbols`, "/usr/bin/tar", [
        "-xzf",
        tarball,
        "-C",
        temp,
        `./${slice}/${bundle}`,
      ]);
      const extracted = path.join(temp, slice, bundle);
      if (!(yield* haloBinaryUUIDs(extracted)).includes(uuid!))
        return yield* failure(`Downloaded ${name} symbols do not match ${uuid}.`);
      yield* fs.rename(extracted, cached);
    }
    yield* fs.copy(cached, destination);
  }
}, Effect.scoped);

export const archiveHaloNative = Effect.fn("haloNative.archive")(function* (
  input: HaloNativeInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* validateSource(input);
  yield* fs.makeDirectory(input.releaseDir, { recursive: true, mode: 0o700 });
  const releaseDir = yield* fs.realPath(input.releaseDir);
  const archive = path.join(releaseDir, HALO_ARCHIVE_NAME);
  const options = path.join(releaseDir, HALO_EXPORT_OPTIONS_NAME);
  const receipt = path.join(releaseDir, RECEIPT_NAME);
  const identity = { source: input.source, version: input.version, build: input.build };
  if (yield* fs.exists(archive)) {
    const previous = object(
      yield* json(yield* fs.readFileString(receipt), "native archive receipt"),
    );
    yield* expectHaloFields("Halo archive receipt", previous, identity);
    if (typeof previous.certificate !== "string" || !/^[A-F0-9]{40}$/.test(previous.certificate)) {
      return yield* failure(
        "The existing archive receipt has no valid signing certificate fingerprint.",
      );
    }
    yield* verifyHaloExportOptions(options, previous.certificate);
    const verified = yield* verifyArchive(archive, input, previous.certificate);
    yield* verifyArchivedHaloLauncherHashes(verified.app, object(previous.launcherIcons));
    yield* Console.log(`Reused verified Halo archive ${input.version} (${input.build}).`);
    return verified;
  }

  const ctx = yield* prepareContext(input);
  const verified = yield* withCacheLock(
    ctx.lane,
    Effect.gen(function* () {
      const stage = yield* stageProject(input, ctx);
      const pending = yield* fs.makeTempDirectoryScoped({
        directory: releaseDir,
        prefix: ".native-",
      });
      const temporaryArchive = path.join(pending, HALO_ARCHIVE_NAME);
      yield* run(
        "Archiving Halo for generic iOS",
        "/usr/bin/xcodebuild",
        [
          "archive",
          "-quiet",
          "-workspace",
          stage.workspace,
          "-scheme",
          "Halo",
          "-configuration",
          "Release",
          "-destination",
          "generic/platform=iOS",
          "-derivedDataPath",
          path.join(ctx.lane, "DerivedData"),
          "-archivePath",
          temporaryArchive,
          "-jobs",
          String(ctx.concurrency.xcodeJobs),
          `CURRENT_PROJECT_VERSION=${input.build}`,
          `MARKETING_VERSION=${input.version}`,
        ],
        { cwd: stage.app, env: stage.env },
      );
      yield* fs.writeFileString(
        path.join(ctx.lane, PUBLIC_ENV_STAMP_NAME),
        `${ctx.stamps.publicEnv}\n`,
      );
      yield* installHaloRuntimeSymbols(
        temporaryArchive,
        yield* fs.readFileString(path.join(stage.app, "ios", "Podfile.lock")),
        ctx.lane,
      );
      const signed = yield* verifyArchive(temporaryArchive, input, ctx.certificate);
      const launcherIcons = yield* verifyHaloArchiveLauncherIcons(
        stage.app,
        temporaryArchive,
        stage.env,
      );
      const imports = path.join(
        stage.app,
        "node_modules",
        "expo-widgets",
        "bundle",
        "build",
        `${REGISTRY_NAME}.imports.js`,
      );
      const expectedImports = `${(yield* Effect.forEach(stage.entries, ({ initialLayout }) => encodeJson(initialLayout).pipe(Effect.map((value) => `import ${value};`)))).join("\n")}\n`;
      if ((yield* fs.readFileString(imports)) !== expectedImports)
        return yield* failure("Xcode's widget registry did not use the staged source imports.");
      const pendingOptions = path.join(pending, HALO_EXPORT_OPTIONS_NAME);
      const pendingReceipt = path.join(pending, RECEIPT_NAME);
      yield* fs.writeFileString(pendingOptions, Plist.build(haloExportOptions(ctx.certificate)), {
        mode: 0o600,
      });
      yield* verifyHaloExportOptions(pendingOptions, ctx.certificate);
      yield* fs.writeFileString(
        pendingReceipt,
        `${yield* encodeJson({ ...identity, certificate: ctx.certificate, launcherIcons })}\n`,
        { mode: 0o600 },
      );
      yield* fs.rename(pendingReceipt, receipt);
      yield* fs.rename(pendingOptions, options);
      yield* fs.rename(temporaryArchive, archive);
      return {
        app: path.join(archive, path.relative(temporaryArchive, signed.app)),
        products: path.join(archive, path.relative(temporaryArchive, signed.products)),
      };
    }),
  );
  yield* Console.log(
    `Verified signed Halo archive ${input.version} (${input.build}) at ${archive}.`,
  );
  return verified;
}, Effect.scoped);
