// oxlint-disable effecttsgo/node-builtin-import -- Atomically persists Halo push device registrations with 0700/0600 POSIX permissions.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { HaloPushDeviceRegistration } from "@t3tools/contracts/haloPush.halo";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

class HaloPushDevicePersistenceError extends Schema.TaggedError<HaloPushDevicePersistenceError>()(
  "HaloPushDevicePersistenceError",
  {},
) {
  override get message(): string {
    return "Failed to persist Halo push device registration";
  }
}

const MAX_DEVICES = 10;
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[0-9a-fA-F]{64,200}$/;

export interface StoredHaloPushDevice {
  readonly deviceId: string;
  readonly token: string;
  readonly apsEnvironment: "sandbox" | "production";
  readonly bundleId: string;
  readonly label?: string;
  readonly updatedAt: number;
}

export interface HaloPushDevicesFile {
  readonly version: 1;
  readonly devices: readonly StoredHaloPushDevice[];
}

const EMPTY_FILE: HaloPushDevicesFile = { version: 1, devices: [] };
const writeLock = Semaphore.makeUnsafe(1);

function parseStoredDevice(value: unknown): StoredHaloPushDevice | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const deviceId = typeof record.deviceId === "string" ? record.deviceId.trim() : "";
  const token = typeof record.token === "string" ? record.token.trim() : "";
  const apsEnvironment = record.apsEnvironment;
  const bundleId = typeof record.bundleId === "string" ? record.bundleId.trim() : "";
  const updatedAt = record.updatedAt;
  if (
    !deviceId ||
    deviceId.length > 128 ||
    !TOKEN_PATTERN.test(token) ||
    (apsEnvironment !== "sandbox" && apsEnvironment !== "production") ||
    !bundleId ||
    bundleId.length > 200 ||
    typeof updatedAt !== "number" ||
    !Number.isFinite(updatedAt) ||
    updatedAt < 0
  ) {
    return null;
  }
  const label =
    typeof record.label === "string" && record.label.trim().length > 0
      ? record.label.trim().slice(0, 100)
      : undefined;
  return {
    deviceId,
    token: token.toLowerCase(),
    apsEnvironment,
    bundleId,
    ...(label !== undefined ? { label } : {}),
    updatedAt,
  };
}

export function parseHaloPushDevicesFile(raw: string): HaloPushDevicesFile {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return EMPTY_FILE;
    }
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1 || !Array.isArray(record.devices)) {
      return EMPTY_FILE;
    }
    const devices: StoredHaloPushDevice[] = [];
    for (const entry of record.devices) {
      const device = parseStoredDevice(entry);
      if (device) devices.push(device);
    }
    return { version: 1, devices };
  } catch {
    return EMPTY_FILE;
  }
}

export function upsertHaloPushDevice(
  file: HaloPushDevicesFile,
  registration: HaloPushDeviceRegistration,
  now: number,
): { readonly file: HaloPushDevicesFile; readonly changed: boolean } {
  const deviceId = registration.deviceId.trim();
  const token = registration.token.toLowerCase();
  const apsEnvironment = registration.apsEnvironment;
  const bundleId = registration.bundleId.trim();
  const label =
    registration.label !== undefined && registration.label.trim().length > 0
      ? registration.label.trim().slice(0, 100)
      : undefined;

  const existing = file.devices.find((entry) => entry.deviceId === deviceId);
  const hasDuplicateToken = file.devices.some(
    (entry) => entry.deviceId !== deviceId && entry.token.toLowerCase() === token,
  );

  if (existing && !hasDuplicateToken && file.devices.length <= MAX_DEVICES) {
    const fieldsUnchanged =
      existing.token === token &&
      existing.apsEnvironment === apsEnvironment &&
      existing.bundleId === bundleId &&
      existing.label === label;
    const isFresh = now - existing.updatedAt <= REFRESH_INTERVAL_MS;
    if (fieldsUnchanged && isFresh) {
      return { file, changed: false };
    }
  }

  const nextEntry: StoredHaloPushDevice = {
    deviceId,
    token,
    apsEnvironment,
    bundleId,
    ...(label !== undefined ? { label } : {}),
    updatedAt: now,
  };

  const remaining = file.devices
    .filter((entry) => entry.deviceId !== deviceId && entry.token.toLowerCase() !== token)
    .toSorted((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_DEVICES - 1);

  const devices = [nextEntry, ...remaining].toSorted(
    (left, right) => right.updatedAt - left.updatedAt,
  );

  return {
    file: { version: 1, devices },
    changed: true,
  };
}

async function readDevicesFile(devicesPath: string): Promise<HaloPushDevicesFile> {
  try {
    const raw = await NodeFSP.readFile(devicesPath, "utf8");
    return parseHaloPushDevicesFile(raw);
  } catch {
    return EMPTY_FILE;
  }
}

async function writeDevicesFileAtomic(
  pushDir: string,
  devicesPath: string,
  file: HaloPushDevicesFile,
): Promise<void> {
  await NodeFSP.mkdir(pushDir, { recursive: true, mode: 0o700 });
  await NodeFSP.chmod(pushDir, 0o700);
  const tempPath = NodePath.join(pushDir, `.devices-${process.pid}-${NodeCrypto.randomUUID()}.tmp`);
  try {
    await NodeFSP.writeFile(tempPath, `${JSON.stringify(file, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await NodeFSP.rename(tempPath, devicesPath);
  } finally {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => {});
  }
}

export const registerHaloPushDevice = Effect.fn("HaloPushDevices.register")(function* (
  baseDir: string,
  registration: HaloPushDeviceRegistration,
): Effect.fn.Return<void> {
  const pushDir = NodePath.join(baseDir, "halo-push");
  const devicesPath = NodePath.join(pushDir, "devices.json");
  yield* writeLock.withPermit(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const current = yield* Effect.promise(() => readDevicesFile(devicesPath));
      const { file, changed } = upsertHaloPushDevice(current, registration, now);
      if (!changed) return;
      yield* Effect.tryPromise({
        try: () => writeDevicesFileAtomic(pushDir, devicesPath, file),
        catch: () => new HaloPushDevicePersistenceError(),
      }).pipe(Effect.orDie);
    }),
  );
});
