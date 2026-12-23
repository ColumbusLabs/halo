import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import Plist from "plist";

class HaloArchiveError extends Schema.TaggedError<
  HaloArchiveError,
  { readonly brand: unique symbol }
>()("HaloArchiveError", { message: Schema.String }) {}

export const HALO_TEAM_ID = "78PXX669LQ";
export const HALO_BUNDLE_ID = "com.columbuslabs.halo";
export const HALO_ARCHIVE_NAME = "Halo.xcarchive";
export const HALO_EXPORT_OPTIONS_NAME = "ExportOptions.plist";
export const HALO_TARGETS = [
  {
    target: "Halo",
    product: "Halo.app",
    id: HALO_BUNDLE_ID,
    profile: "Halo App Store Distribution",
  },
  {
    target: "ExpoWidgetsTarget",
    product: "Halo.app/PlugIns/ExpoWidgetsTarget.appex",
    id: `${HALO_BUNDLE_ID}.widgets`,
    profile: "Halo Widgets App Store Distribution",
  },
  {
    target: "expo-sharing-extension",
    product: "Halo.app/PlugIns/expo-sharing-extension.appex",
    id: `${HALO_BUNDLE_ID}.sharing`,
    profile: "Halo Sharing App Store Distribution",
  },
] as const;

const exportSettings = {
  method: "app-store-connect",
  destination: "upload",
  teamID: HALO_TEAM_ID,
  testFlightInternalTestingOnly: true,
  manageAppVersionAndBuildNumber: false,
} as const;

const signingSettings = (certificate: string) => ({
  signingStyle: "manual",
  signingCertificate: certificate,
});

const provisioningProfiles = Object.fromEntries(
  HALO_TARGETS.map(({ id, profile }) => [id, profile]),
);

export function haloExportOptions(certificate: string): Plist.PlistObject {
  return { ...exportSettings, ...signingSettings(certificate), provisioningProfiles };
}

const isDictionary = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && value.constructor === Object;

export const readHaloPlist = Effect.fn("haloArchive.readPlist")(function* (file: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const process = yield* spawner.spawn(
    ChildProcess.make("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", file], {
      stderr: "inherit",
    }),
  );
  const [xml, code] = yield* Effect.all(
    [process.stdout.pipe(Stream.decodeText(), Stream.mkString), process.exitCode],
    { concurrency: 2 },
  );
  if (code !== 0) {
    return yield* new HaloArchiveError({ message: `Could not read property list ${file}.` });
  }
  const parsed = yield* Effect.try({
    try: () => Plist.parse(xml),
    catch: () => new HaloArchiveError({ message: `Could not parse property list ${file}.` }),
  });
  if (!isDictionary(parsed)) {
    return yield* new HaloArchiveError({ message: `Expected a dictionary in ${file}.` });
  }
  return parsed;
}, Effect.scoped);

export const expectHaloFields = Effect.fn("haloArchive.expectFields")(function* (
  label: string,
  actual: unknown,
  expected: Readonly<Record<string, string | boolean>>,
) {
  if (!isDictionary(actual)) {
    return yield* new HaloArchiveError({
      message: `Expected a property list dictionary for ${label}.`,
    });
  }
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      return yield* new HaloArchiveError({
        message: `${label} has invalid ${key}, expected ${String(value)}.`,
      });
    }
  }
});

export const haloBinaryUUIDs = Effect.fn("haloArchive.binaryUUIDs")(function* (file: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* spawner.string(
    ChildProcess.make("/usr/bin/xcrun", ["dwarfdump", "--uuid", file]),
  );
  const ids = Array.from(output.matchAll(/^UUID: ([a-f0-9-]{36}) /gim), (match) =>
    match[1]!.toUpperCase(),
  );
  if (!ids.length)
    return yield* new HaloArchiveError({ message: `No Mach-O UUID found in ${file}.` });
  return ids;
});

const verifyHaloSymbols = Effect.fn("haloArchive.verifySymbols")(function* (archive: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const products = path.join(archive, "Products", "Applications");
  const bundles = HALO_TARGETS.map(({ product }) => path.join(products, product));
  for (const bundle of bundles) {
    const frameworks = path.join(bundle, "Frameworks");
    if (!(yield* fs.exists(frameworks))) continue;
    for (const entry of yield* fs.readDirectory(frameworks)) {
      if (entry.endsWith(".framework")) bundles.push(path.join(frameworks, entry));
    }
  }
  const missing: string[] = [];
  for (const bundle of bundles) {
    const name = path.basename(bundle);
    const executable = path.basename(name, path.extname(name));
    const dwarf = path.join(
      archive,
      "dSYMs",
      name + ".dSYM",
      "Contents",
      "Resources",
      "DWARF",
      executable,
    );
    const expected = yield* haloBinaryUUIDs(path.join(bundle, executable));
    const actual = (yield* fs.exists(dwarf)) ? yield* haloBinaryUUIDs(dwarf) : [];
    for (const uuid of expected) if (!actual.includes(uuid)) missing.push(`${name} (${uuid})`);
  }
  if (missing.length)
    return yield* new HaloArchiveError({
      message: `Missing matching Halo dSYMs: ${missing.join(", ")}`,
    });
});

export const verifyHaloSignedBundles = Effect.fn("haloArchive.verifySignedBundles")(function* (
  archive: string,
  { version, build }: { readonly version: string; readonly build: string },
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const products = path.join(archive, "Products", "Applications");
  const info = yield* readHaloPlist(path.join(archive, "Info.plist"));
  const versions = { CFBundleShortVersionString: version, CFBundleVersion: build };
  yield* expectHaloFields("Halo archive", info.ApplicationProperties, versions);
  for (const { target, product, id } of HALO_TARGETS) {
    const plist = yield* readHaloPlist(path.join(products, product, "Info.plist"));
    yield* expectHaloFields(`Archived ${target}`, plist, { ...versions, CFBundleIdentifier: id });
  }

  const app = path.join(products, HALO_TARGETS[0].product);
  const status = yield* spawner.exitCode(
    ChildProcess.make("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
      stderr: "inherit",
    }),
  );
  if (status !== 0) {
    return yield* new HaloArchiveError({
      message: "The Halo archive’s signature failed verification.",
    });
  }
  yield* verifyHaloSymbols(archive);
  return { products, app };
});

export const verifyHaloExportOptions = Effect.fn("haloArchive.verifyExportOptions")(function* (
  file: string,
  certificate?: string,
) {
  const options = yield* readHaloPlist(file);
  yield* expectHaloFields("Halo export options", options, exportSettings);
  if (certificate) {
    yield* expectHaloFields("Halo export signing settings", options, signingSettings(certificate));
    yield* expectHaloFields(
      "Halo export profiles",
      options.provisioningProfiles,
      provisioningProfiles,
    );
  }
});
