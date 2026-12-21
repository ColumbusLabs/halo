import { describe, expect, it } from "vite-plus/test";

import {
  chooseHaloDesktopVersion,
  haloDesktopReleaseBlankConnectEnv,
  missingReleaseAssets,
  parseHaloReleases,
  parseUpstreamReleases,
  rustPathRemapEnv,
  taggedCommit,
} from "./halo-desktop-release.ts";
import { loadRepoEnv } from "./lib/public-config.ts";

describe("parseUpstreamReleases", () => {
  it("lists stable tags newest first at their peeled commits", () => {
    const releases = parseUpstreamReleases(
      [
        "aaa\trefs/tags/v0.1.9",
        "bbb\trefs/tags/v0.1.15",
        "ccc\trefs/tags/v0.1.15^{}",
        "ddd\trefs/tags/v0.1.16-nightly.20261210.6030",
        "eee\trefs/tags/v0.1.14",
      ].join("\n"),
    );
    expect(releases).toEqual([
      { version: "0.1.15", commit: "ccc" },
      { version: "0.1.14", commit: "eee" },
      { version: "0.1.9", commit: "aaa" },
    ]);
  });
});

describe("chooseHaloDesktopVersion", () => {
  it("ships a T3 Code release Halo has not shipped", () => {
    expect(chooseHaloDesktopVersion({ upstream: "0.1.15", released: ["0.1.14"], now: false })).toBe(
      "0.1.15",
    );
    expect(chooseHaloDesktopVersion({ upstream: "0.1.15", released: [], now: true })).toBe(
      "0.1.15",
    );
  });

  it("waits for T3 Code unless a release is asked for", () => {
    expect(
      chooseHaloDesktopVersion({ upstream: "0.1.15", released: ["0.1.15"], now: false }),
    ).toBeNull();
  });

  it("numbers early releases between this T3 Code release and the next", () => {
    expect(chooseHaloDesktopVersion({ upstream: "0.1.15", released: ["0.1.15"], now: true })).toBe(
      "0.1.16-halo.1",
    );
    expect(
      chooseHaloDesktopVersion({
        upstream: "0.1.15",
        released: ["0.1.15", "0.1.16-halo.1", "0.1.16-halo.2", "0.1.15-halo.9"],
        now: true,
      }),
    ).toBe("0.1.16-halo.3");
  });
});

describe("parseHaloReleases", () => {
  it("separates published releases from drafts and ignores non-version tags", () => {
    const inventory = parseHaloReleases(
      JSON.stringify([
        { tagName: "v0.1.15", isDraft: true },
        { tagName: "v0.1.14", isDraft: false },
        { tagName: "v0.1.15-halo.1", isDraft: false },
        { tagName: "nightly", isDraft: false },
        { tagName: "", isDraft: true },
      ]),
    );
    expect(inventory).toEqual({
      published: ["0.1.14", "0.1.15-halo.1"],
      drafts: ["0.1.15"],
    });
    // A draft does not count as shipped or bump `--now` to the next patch.
    expect(
      chooseHaloDesktopVersion({
        upstream: "0.1.15",
        released: inventory.published,
        now: false,
      }),
    ).toBe("0.1.15");
    expect(
      chooseHaloDesktopVersion({
        upstream: "0.1.15",
        released: inventory.published,
        now: true,
      }),
    ).toBe("0.1.15");
  });
});

describe("taggedCommit", () => {
  it("reads exactly the tag, peeled when annotated", () => {
    const lightweight = "aaa\trefs/tags/v0.1.16\n";
    expect(taggedCommit(lightweight, "v0.1.16")).toBe("aaa");
    expect(taggedCommit("bbb\trefs/tags/v0.1.16\nccc\trefs/tags/v0.1.16^{}\n", "v0.1.16")).toBe(
      "ccc",
    );
    expect(taggedCommit("ddd\trefs/tags/v0.1.16-halo.1\n", "v0.1.16")).toBeNull();
    expect(taggedCommit("", "v0.1.16")).toBeNull();
  });
});

describe("missingReleaseAssets", () => {
  it("names built files an interrupted upload left out", () => {
    const built = ["Halo-0.1.16-arm64.dmg", "Halo-0.1.16-arm64.zip", "latest-mac.yml"];
    expect(missingReleaseAssets(built, ["Halo-0.1.16-arm64.dmg", "latest-mac.yml"])).toEqual([
      "Halo-0.1.16-arm64.zip",
    ]);
    expect(missingReleaseAssets(built, built)).toEqual([]);
  });
});

describe("rustPathRemapEnv", () => {
  it("remaps the home folder to ~ for the Apple silicon resource monitor build", () => {
    expect(rustPathRemapEnv("/Users/builder")).toEqual({
      CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS: "--remap-path-prefix=/Users/builder=~",
    });
  });

  it("refuses a home folder Cargo would split or that is not absolute", () => {
    expect(() => rustPathRemapEnv("/Users/some one")).toThrow();
    expect(() => rustPathRemapEnv("")).toThrow();
  });
});

describe("haloDesktopReleaseBlankConnectEnv", () => {
  it("blanks inherited canonical relay OTLP vars alongside VITE aliases and Clerk/relay keys", () => {
    const inheritedDummyEnv: Record<string, string> = {
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_dummy_canonical",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_test_dummy_vite",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_dummy_expo",
      T3CODE_CLERK_JWT_TEMPLATE: "dummy-jwt-canonical",
      VITE_CLERK_JWT_TEMPLATE: "dummy-jwt-vite",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "dummy-jwt-expo",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "dummy-oauth-canonical",
      VITE_CLERK_CLI_OAUTH_CLIENT_ID: "dummy-oauth-vite",
      T3CODE_RELAY_URL: "https://relay.example.test/canonical",
      VITE_T3CODE_RELAY_URL: "https://relay.example.test/vite",
      T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://otlp.example.test/v1/traces/canonical",
      VITE_RELAY_OTLP_TRACES_URL: "https://otlp.example.test/v1/traces/vite",
      T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "dummy-dataset-canonical",
      VITE_RELAY_OTLP_TRACES_DATASET: "dummy-dataset-vite",
      T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "dummy-token-canonical",
      VITE_RELAY_OTLP_TRACES_TOKEN: "dummy-token-vite",
    };

    const mergedEnv = {
      ...inheritedDummyEnv,
      ...haloDesktopReleaseBlankConnectEnv(),
    };

    const resolved = loadRepoEnv({ baseEnv: mergedEnv, repoRoot: import.meta.dirname });
    for (const key of Object.keys(inheritedDummyEnv)) {
      expect(resolved[key], `${key} should be blanked`).toBe("");
    }
  });
});
