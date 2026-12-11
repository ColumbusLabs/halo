import { describe, expect, it } from "vite-plus/test";

import { chooseHaloDesktopVersion, parseUpstreamReleases } from "./halo-desktop-release.ts";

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
