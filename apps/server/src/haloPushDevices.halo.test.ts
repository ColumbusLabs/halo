// oxlint-disable effecttsgo/node-builtin-import -- Verifies atomic file persistence and POSIX permissions in temp dirs.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { HaloPushDeviceRegistration } from "@t3tools/contracts/haloPush.halo";
import * as Effect from "effect/Effect";

import {
  parseHaloPushDevicesFile,
  registerHaloPushDevice,
  upsertHaloPushDevice,
  type HaloPushDevicesFile,
} from "./haloPushDevices.halo.ts";

const tokenA = "aa".repeat(32);
const tokenB = "bb".repeat(32);
const tokenC = "cc".repeat(32);
const baseTime = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const makeRegistration = (
  overrides: Partial<HaloPushDeviceRegistration> = {},
): HaloPushDeviceRegistration => ({
  deviceId: "device-1",
  token: tokenA,
  apsEnvironment: "production",
  bundleId: "com.columbuslabs.halo",
  label: "Zach's iPhone",
  ...overrides,
});

describe("haloPushDevices", () => {
  it("parses missing, corrupt, and partially invalid device files safely", () => {
    expect(parseHaloPushDevicesFile("")).toEqual({ version: 1, devices: [] });
    expect(parseHaloPushDevicesFile("{bad json")).toEqual({ version: 1, devices: [] });
    expect(parseHaloPushDevicesFile(JSON.stringify({ version: 2, devices: [] }))).toEqual({
      version: 1,
      devices: [],
    });
    expect(parseHaloPushDevicesFile(JSON.stringify({ version: 1, devices: "nope" }))).toEqual({
      version: 1,
      devices: [],
    });

    const parsed = parseHaloPushDevicesFile(
      JSON.stringify({
        version: 1,
        devices: [
          {
            deviceId: "device-1",
            token: tokenA.toUpperCase(),
            apsEnvironment: "production",
            bundleId: "com.columbuslabs.halo",
            label: "  iPhone 16 Pro  ",
            updatedAt: baseTime,
          },
          {
            deviceId: "",
            token: tokenB,
            apsEnvironment: "production",
            bundleId: "x",
            updatedAt: 1,
          },
          {
            deviceId: "bad-token",
            token: "not-hex",
            apsEnvironment: "production",
            bundleId: "com.columbuslabs.halo",
            updatedAt: baseTime,
          },
          {
            deviceId: "bad-env",
            token: tokenB,
            apsEnvironment: "staging",
            bundleId: "com.columbuslabs.halo",
            updatedAt: baseTime,
          },
        ],
      }),
    );

    expect(parsed).toEqual({
      version: 1,
      devices: [
        {
          deviceId: "device-1",
          token: tokenA,
          apsEnvironment: "production",
          bundleId: "com.columbuslabs.halo",
          label: "iPhone 16 Pro",
          updatedAt: baseTime,
        },
      ],
    });
  });

  it("inserts new devices and replaces existing entries by deviceId", () => {
    const empty: HaloPushDevicesFile = { version: 1, devices: [] };
    const first = upsertHaloPushDevice(
      empty,
      makeRegistration({ token: tokenA.toUpperCase() }),
      baseTime,
    );
    expect(first.changed).toBe(true);
    expect(first.file.devices).toEqual([
      {
        deviceId: "device-1",
        token: tokenA,
        apsEnvironment: "production",
        bundleId: "com.columbuslabs.halo",
        label: "Zach's iPhone",
        updatedAt: baseTime,
      },
    ]);

    const replaced = upsertHaloPushDevice(
      first.file,
      {
        deviceId: "device-1",
        token: tokenB,
        apsEnvironment: "sandbox",
        bundleId: "com.columbuslabs.halo.dev",
      },
      baseTime + 10_000,
    );
    expect(replaced.changed).toBe(true);
    expect(replaced.file.devices).toEqual([
      {
        deviceId: "device-1",
        token: tokenB,
        apsEnvironment: "sandbox",
        bundleId: "com.columbuslabs.halo.dev",
        updatedAt: baseTime + 10_000,
      },
    ]);
  });

  it("deduplicates another device holding the same APNs token", () => {
    const initial: HaloPushDevicesFile = {
      version: 1,
      devices: [
        {
          deviceId: "old-install",
          token: tokenA,
          apsEnvironment: "production",
          bundleId: "com.columbuslabs.halo",
          updatedAt: baseTime - 5_000,
        },
        {
          deviceId: "other-phone",
          token: tokenB,
          apsEnvironment: "production",
          bundleId: "com.columbuslabs.halo",
          updatedAt: baseTime - 2_000,
        },
      ],
    };

    const next = upsertHaloPushDevice(
      initial,
      makeRegistration({ deviceId: "reinstalled-phone", token: tokenA.toUpperCase() }),
      baseTime,
    );
    expect(next.changed).toBe(true);
    expect(next.file.devices.map((device) => [device.deviceId, device.token])).toEqual([
      ["reinstalled-phone", tokenA],
      ["other-phone", tokenB],
    ]);
  });

  it("skips writes within 24h when unchanged and refreshes updatedAt after 24h", () => {
    const first = upsertHaloPushDevice({ version: 1, devices: [] }, makeRegistration(), baseTime);

    const withinDay = upsertHaloPushDevice(first.file, makeRegistration(), baseTime + DAY_MS);
    expect(withinDay.changed).toBe(false);
    expect(withinDay.file).toBe(first.file);

    const afterDay = upsertHaloPushDevice(first.file, makeRegistration(), baseTime + DAY_MS + 1);
    expect(afterDay.changed).toBe(true);
    expect(afterDay.file.devices[0]?.updatedAt).toBe(baseTime + DAY_MS + 1);
  });

  it("caps stored devices at 10 by evicting the oldest updatedAt", () => {
    let file: HaloPushDevicesFile = { version: 1, devices: [] };
    for (let index = 0; index < 10; index += 1) {
      const token = index.toString(16).padStart(2, "0").repeat(32);
      file = upsertHaloPushDevice(
        file,
        makeRegistration({ deviceId: `device-${index}`, token }),
        baseTime + index * 1_000,
      ).file;
    }
    expect(file.devices).toHaveLength(10);

    const added = upsertHaloPushDevice(
      file,
      makeRegistration({ deviceId: "device-10", token: tokenC }),
      baseTime + 20_000,
    );
    expect(added.changed).toBe(true);
    expect(added.file.devices).toHaveLength(10);
    expect(added.file.devices.some((device) => device.deviceId === "device-0")).toBe(false);
    expect(added.file.devices[0]?.deviceId).toBe("device-10");
  });

  it.effect(
    "writes devices.json atomically with 0700/0600 permissions and avoids redundant rewrites",
    () =>
      Effect.gen(function* () {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "halo-push-devices-test-"));
        try {
          const pushDir = NodePath.join(dir, "halo-push");
          const devicesPath = NodePath.join(pushDir, "devices.json");

          yield* registerHaloPushDevice(dir, makeRegistration());
          const dirMode = NodeFS.statSync(pushDir).mode & 0o777;
          const fileStat = NodeFS.statSync(devicesPath);
          expect(dirMode).toBe(0o700);
          expect(fileStat.mode & 0o777).toBe(0o600);

          const persisted = parseHaloPushDevicesFile(NodeFS.readFileSync(devicesPath, "utf8"));
          expect(persisted.devices).toHaveLength(1);
          expect(persisted.devices[0]?.deviceId).toBe("device-1");
          expect(persisted.devices[0]?.token).toBe(tokenA);

          const inoBefore = fileStat.ino;
          yield* registerHaloPushDevice(dir, makeRegistration());
          expect(NodeFS.statSync(devicesPath).ino).toBe(inoBefore);
          expect(NodeFS.readdirSync(pushDir)).toEqual(["devices.json"]);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }),
  );
});
