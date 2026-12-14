import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeMethods } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import Plist from "plist";
import { expect, it as viteIt } from "vite-plus/test";

import {
  assertNativeHaloPlist,
  canonicalWidgetImports,
  classifyHaloNativeStamps,
  haloArchiveConcurrency,
  matchesHaloPodLock,
  parseAppleDistributionIdentities,
  pruneStaleCacheLanes,
  verifyArchivedHaloLauncherHashes,
} from "./halo-testflight-native.ts";
import { HALO_TARGETS } from "./halo-testflight-archive.ts";
import {
  configureHaloReleaseSigning,
  haloReleaseBuildSettings,
  makeXcodeProjectReader,
} from "./lib/halo-testflight-xcode.ts";

const it = makeMethods(viteIt);

it.effect("rejects a literal build number in the checked-in widget plist", () =>
  Effect.gen(function* () {
    const result = yield* assertNativeHaloPlist("ExpoWidgetsTarget", {
      CFBundleShortVersionString: "$(MARKETING_VERSION)",
      CFBundleVersion: "4",
      ExpoWidgetsAppGroupIdentifier: "group.com.columbuslabs.halo",
      NSExtension: { NSExtensionPointIdentifier: "com.apple.widgetkit-extension" },
    }).pipe(Effect.flip);
    expect(result.message).toMatch(/CFBundleVersion/);
  }),
);

it.effect("checks the sharing plist uses the shared build settings", () =>
  assertNativeHaloPlist("expo-sharing-extension", {
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleShortVersionString: "$(MARKETING_VERSION)",
    CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
    AppGroupId: "group.com.columbuslabs.halo",
    MainTargetUrlScheme: "halo",
    NSExtension: { NSExtensionPointIdentifier: "com.apple.share-services" },
  }),
);

it.effect("checks the production Xcode project uses shared bundle version settings", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const native = yield* path.fromFileUrl(new URL("../apps/mobile/native/ios/", import.meta.url));
    for (const target of ["Halo", "ExpoWidgetsTarget", "expo-sharing-extension"] as const) {
      const info = yield* fs.readFileString(path.join(native, target, "Info.plist"));
      const fields = Plist.parse(info);
      if (typeof fields !== "object" || !fields || Array.isArray(fields)) {
        throw new Error(`Invalid Info.plist for ${target}`);
      }
      yield* assertNativeHaloPlist(target, fields as Record<string, unknown>);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("allows relocated local podspec checksums and rejects dependency drift", () => {
  const committed = [
    "PODS:",
    "  - EXUpdates (58.0.20)",
    "  - OtherPod (2.0)",
    "",
    "SPEC CHECKSUMS:",
    "  EXUpdates: abc123",
    "  OtherPod: def456",
    "",
    "PODFILE CHECKSUM: 789abc",
    "",
  ].join("\n");
  const relocated = committed.replace("abc123", "789abc");
  expect(matchesHaloPodLock(committed, relocated)).toBe(true);
  expect(matchesHaloPodLock(committed, relocated.replace("2.0", "3.0"))).toBe(false);
  expect(matchesHaloPodLock(committed, relocated.replace("def456", "bad000"))).toBe(false);
});

it.effect("rejects absolute widget imports through a symlink alias before bundling", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "halo-widget-path-" });
    const app = path.join(yield* fs.realPath(temporary), "source");
    const alias = path.join(temporary, "alias");
    const layout = path.join(app, "AgentActivityWidget.tsx");
    yield* fs.makeDirectory(app);
    yield* fs.writeFileString(layout, "export {};\n");
    yield* fs.symlink(app, alias);
    const registry = (initialLayout: string) => ({
      widgets: [{ name: "AgentActivity", initialLayout }],
    });

    const canonical = yield* canonicalWidgetImports(app, registry("./AgentActivityWidget.tsx"));
    expect(canonical).toEqual([{ name: "AgentActivity", initialLayout: layout }]);
    const stale = yield* canonicalWidgetImports(
      app,
      registry(path.join(alias, "AgentActivityWidget.tsx")),
    ).pipe(Effect.flip);
    expect(stale.message).toMatch(/physical path/);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "checks both advertised launcher image hashes on a resumed archive",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const app = yield* fs.makeTempDirectoryScoped({ prefix: "halo-launcher-proof-" });
      const ipad = path.join(app, "AppIcon76x76@2x~ipad.png");
      const primary = (name: string) => ({
        CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon", CFBundleIconFiles: [name] },
      });
      yield* fs.writeFileString(
        path.join(app, "Info.plist"),
        Plist.build({
          CFBundleIcons: primary("AppIcon60x60"),
          "CFBundleIcons~ipad": primary("AppIcon76x76"),
        }),
      );
      yield* fs.writeFileString(path.join(app, "AppIcon60x60@2x.png"), "image");
      yield* fs.writeFileString(ipad, "image");
      const digest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode("image")),
      );
      const expected = {
        "AppIcon60x60@2x.png": new Uint8Array(digest).toHex(),
        "AppIcon76x76@2x~ipad.png": new Uint8Array(digest).toHex(),
      };
      yield* verifyArchivedHaloLauncherHashes(app, expected);
      yield* fs.writeFileString(ipad, "stale image");
      const stale = yield* verifyArchivedHaloLauncherHashes(app, expected).pipe(Effect.flip);
      expect(stale.message).toContain(`expected ${expected["AppIcon76x76@2x~ipad.png"]}`);
      const staleDigest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode("stale image")),
      );
      expect(stale.message).not.toContain(new Uint8Array(staleDigest).toHex());
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("configures Release signing and refuses a stale app bundle ID", () => {
  const release: Record<string, string> = {
    PRODUCT_BUNDLE_IDENTIFIER: "com.columbuslabs.halo",
    PROVISIONING_PROFILE: "old",
  };
  const debug = { CODE_SIGN_STYLE: "Automatic" };
  const project = {
    hash: {
      project: {
        objects: {
          PBXNativeTarget: {
            app: {
              name: "Halo",
              buildConfigurationList: "appConfig",
              buildPhases: [{ value: "bundle" }],
            },
          },
          PBXShellScriptBuildPhase: {
            bundle: { name: "Bundle React Native code and images", alwaysOutOfDate: 1 },
          },
          XCConfigurationList: {
            appConfig: { buildConfigurations: [{ value: "debug" }, { value: "release" }] },
          },
          XCBuildConfiguration: {
            debug: { name: "Debug", buildSettings: debug },
            release: { name: "Release", buildSettings: release },
          },
        },
      },
    },
    writeSync: () => "signed",
  };
  const options = { team: "team", certificate: "certificate", version: "3.0.0", build: "42" };
  const targets = [{ target: "Halo", id: "com.columbuslabs.halo", profile: "App Store Profile" }];
  expect(configureHaloReleaseSigning(project, targets, options)).toBe("signed");
  expect(release).toMatchObject({
    CODE_SIGN_STYLE: "Manual",
    PROVISIONING_PROFILE_SPECIFIER: '"App Store Profile"',
    CURRENT_PROJECT_VERSION: "42",
  });
  expect(release).not.toHaveProperty("PROVISIONING_PROFILE");
  expect(debug.CODE_SIGN_STYLE).toBe("Automatic");
  expect(() =>
    configureHaloReleaseSigning(project, [{ ...targets[0]!, id: "wrong" }], options),
  ).toThrow("Wrong Release bundle identifier");
});

it("deduplicates identical Apple Distribution identities across keychains", () => {
  const sha = "A".repeat(40);
  const other = "B".repeat(40);
  const output = [
    `  1) ${sha} "Apple Distribution: Columbus Labs LLC (78PXX669LQ)"`,
    `  2) ${sha} "Apple Distribution: Columbus Labs LLC (78PXX669LQ)"`,
    `  3) ${other} "Apple Development: Developer (78PXX669LQ)"`,
    "     3 valid identities found",
  ].join("\n");
  expect(parseAppleDistributionIdentities(output)).toEqual([sha]);
});

it.effect("parses and validates the checked-in Halo Xcode project", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const mobileManifest = yield* path.fromFileUrl(
      new URL("../apps/mobile/package.json", import.meta.url),
    );
    const pbxproj = yield* path.fromFileUrl(
      new URL("../apps/mobile/native/ios/Halo.xcodeproj/project.pbxproj", import.meta.url),
    );
    const readProject = makeXcodeProjectReader(mobileManifest);
    const settings = haloReleaseBuildSettings(readProject(pbxproj), HALO_TARGETS);
    expect(settings.map((entry) => entry.target.target)).toEqual([
      "Halo",
      "ExpoWidgetsTarget",
      "expo-sharing-extension",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("sizes Xcode jobs and Metro workers to host hardware with optional override", () => {
  const GiB = 1024 ** 3;
  expect(haloArchiveConcurrency(10, 16 * GiB)).toEqual({ xcodeJobs: 6, metroWorkers: 4 });
  expect(haloArchiveConcurrency(14, 36 * GiB)).toEqual({ xcodeJobs: 8, metroWorkers: 4 });
  expect(haloArchiveConcurrency(4, 8 * GiB)).toEqual({ xcodeJobs: 2, metroWorkers: 2 });
  expect(haloArchiveConcurrency(10, 16 * GiB, "3")).toEqual({ xcodeJobs: 3, metroWorkers: 4 });
});

it("isolates deps, native project, and pod stamps from unrelated edits and existing Swift edits", () => {
  const base = [
    "100644 blob aaa\tpnpm-lock.yaml",
    "100644 blob bbb\tapps/web/package.json",
    "100644 blob ccc\tapps/mobile/package.json",
    "100644 blob ddd\tapps/mobile/src/App.tsx",
    "100644 blob eee\tapps/mobile/native/ios/Halo/Info.plist",
    "100644 blob fff\tapps/mobile/modules/halo-native-controls/ios/HaloNativeControls.podspec",
    "100644 blob 111\tapps/mobile/modules/halo-native-controls/ios/HaloFeedScrollSmootherView.swift",
  ];
  const initial = classifyHaloNativeStamps(base);

  // Unrelated web package.json, mobile JS, and in-place Swift content edits keep all stamps equal.
  const inPlaceEdit = classifyHaloNativeStamps([
    "100644 blob aaa\tpnpm-lock.yaml",
    "100644 blob zzz\tapps/web/package.json",
    "100644 blob ccc\tapps/mobile/package.json",
    "100644 blob yyy\tapps/mobile/src/App.tsx",
    "100644 blob eee\tapps/mobile/native/ios/Halo/Info.plist",
    "100644 blob fff\tapps/mobile/modules/halo-native-controls/ios/HaloNativeControls.podspec",
    "100644 blob 999\tapps/mobile/modules/halo-native-controls/ios/HaloFeedScrollSmootherView.swift",
  ]);
  expect(inPlaceEdit).toEqual(initial);

  // Adding a new Swift file to a local module invalidates only podsInputs (needs pod install).
  const addedSwift = classifyHaloNativeStamps([
    ...base,
    "100644 blob 222\tapps/mobile/modules/halo-native-controls/ios/NewHelper.swift",
  ]);
  expect(addedSwift.depsInputs).toEqual(initial.depsInputs);
  expect(addedSwift.nativeProjectInputs).toEqual(initial.nativeProjectInputs);
  expect(addedSwift.podsInputs).not.toEqual(initial.podsInputs);
});

it.effect(
  "prunes superseded unlocked cache lanes while preserving active, locked, and lock files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "halo-cache-prune-" });
      const active = "a".repeat(64);
      const stale = "b".repeat(64);
      const locked = "c".repeat(64);
      yield* fs.makeDirectory(path.join(root, active));
      yield* fs.makeDirectory(path.join(root, stale));
      yield* fs.makeDirectory(path.join(root, locked));
      yield* fs.writeFileString(path.join(root, locked, "native.lock"), "123\n");
      yield* fs.writeFileString(path.join(root, "dev-runner.sqlite"), "");

      const removed = yield* pruneStaleCacheLanes(root, active);
      expect(removed).toBe(1);
      expect(yield* fs.exists(path.join(root, active))).toBe(true);
      expect(yield* fs.exists(path.join(root, stale))).toBe(false);
      expect(yield* fs.exists(path.join(root, locked))).toBe(true);
      expect(yield* fs.exists(path.join(root, "dev-runner.sqlite"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
