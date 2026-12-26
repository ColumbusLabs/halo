// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeUtil from "node:util";

import { inspectMacApps, type HaloMacAppStatus } from "./apps.halo.ts";
import type { HaloMacServices } from "./services.halo.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export type HaloMacMemoryPressure = "normal" | "warning" | "critical" | "unknown";

export interface HaloMacStatus {
  readonly hostname: string;
  readonly sampledAt: number;
  readonly uptimeSeconds: number;
  readonly cpuUtilization: number | null;
  readonly cpuCount: number;
  readonly totalMemoryBytes: number;
  readonly availableMemoryBytes: number;
  readonly usedMemoryBytes: number;
  readonly memoryPressure: HaloMacMemoryPressure;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly apps: readonly HaloMacAppStatus[];
  readonly services?: HaloMacServices;
}

export interface CpuTotals {
  readonly idle: number;
  readonly total: number;
  readonly count: number;
  readonly atMs: number;
}

const CPU_DELTA_MAX_AGE_MS = 60_000;

export function readCpuTotals(nowMs = Date.now()): CpuTotals {
  const cpus = NodeOS.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total, count: cpus.length, atMs: nowMs };
}

export function computeCpuUtilization(before: CpuTotals | null, after: CpuTotals): number | null {
  if (
    before === null ||
    after.atMs - before.atMs > CPU_DELTA_MAX_AGE_MS ||
    before.count !== after.count ||
    after.total <= before.total ||
    after.idle < before.idle
  ) {
    return null;
  }
  const idleFraction = (after.idle - before.idle) / (after.total - before.total);
  return Math.max(0, Math.min(1, 1 - idleFraction));
}

export function parseDarwinVmStatAvailableBytes(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/u.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./mu.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./mu.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./mu.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  const size = Number(pageSize);
  const available = (Number(free) + Number(inactive) + Number(speculative)) * size;
  return Number.isSafeInteger(available) && size > 0 ? available : null;
}

export function parseDarwinMemoryPressure(output: string): HaloMacMemoryPressure {
  const level = Number(output.trim());
  if (level === 1) return "normal";
  if (level === 2) return "warning";
  if (level >= 4) return "critical";
  return "unknown";
}

async function readDarwinAvailableMemory(): Promise<number> {
  try {
    const { stdout } = await execFile("/usr/bin/vm_stat", [], { timeout: 3_000 });
    return parseDarwinVmStatAvailableBytes(stdout) ?? NodeOS.freemem();
  } catch {
    return NodeOS.freemem();
  }
}

export async function readDarwinMemoryPressure(): Promise<HaloMacMemoryPressure> {
  try {
    const { stdout } = await execFile(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: 3_000 },
    );
    return parseDarwinMemoryPressure(stdout);
  } catch {
    return "unknown";
  }
}

async function readRootDisk(): Promise<{
  readonly freeBytes: number | null;
  readonly totalBytes: number | null;
}> {
  try {
    const stats = await NodeFSP.statfs("/");
    const blockSize = Number(stats.bsize);
    const totalBytes = Math.round(Number(stats.blocks) * blockSize);
    const freeBytes = Math.round(Number(stats.bavail) * blockSize);
    if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes)) {
      return { freeBytes: null, totalBytes: null };
    }
    return { freeBytes: Math.max(0, freeBytes), totalBytes: Math.max(0, totalBytes) };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}

export interface CreateMacMetricsSamplerOptions {
  readonly services?: () => Promise<HaloMacServices>;
}

export function createMacMetricsSampler(options?: CreateMacMetricsSamplerOptions) {
  // Prime CPU counters so an initial request shortly after startup needs no artificial delay.
  let previousCpu: CpuTotals | null = readCpuTotals();
  let inFlight: Promise<{
    readonly base: Omit<HaloMacStatus, "hostname">;
  }> | null = null;

  async function sampleCpu() {
    let cpuAfter = readCpuTotals();
    let cpuUtilization = computeCpuUtilization(previousCpu, cpuAfter);
    if (cpuUtilization === null) {
      const first = cpuAfter;
      await new Promise((resolve) => setTimeout(resolve, 180));
      cpuAfter = readCpuTotals();
      cpuUtilization = computeCpuUtilization(first, cpuAfter);
    }
    return { cpuAfter, cpuUtilization };
  }

  async function sampleBase(): Promise<{ readonly base: Omit<HaloMacStatus, "hostname"> }> {
    const [
      { cpuAfter, cpuUtilization },
      availableMemoryBytes,
      memoryPressure,
      disk,
      apps,
      services,
    ] = await Promise.all([
      sampleCpu(),
      readDarwinAvailableMemory(),
      readDarwinMemoryPressure(),
      readRootDisk(),
      inspectMacApps(),
      options?.services?.(),
    ]);
    if (!previousCpu || cpuAfter.atMs >= previousCpu.atMs) previousCpu = cpuAfter;

    const totalMemoryBytes = NodeOS.totalmem();
    const clampedAvailable = Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes));
    const usedMemoryBytes = Math.max(0, totalMemoryBytes - clampedAvailable);

    return {
      base: {
        sampledAt: Date.now(),
        uptimeSeconds: Math.floor(NodeOS.uptime()),
        cpuUtilization,
        cpuCount: cpuAfter.count,
        totalMemoryBytes,
        availableMemoryBytes: clampedAvailable,
        usedMemoryBytes,
        memoryPressure,
        diskFreeBytes: disk.freeBytes,
        diskTotalBytes: disk.totalBytes,
        apps,
        ...(services !== undefined ? { services } : {}),
      },
    };
  }

  return async function sampleMacStatus(
    labelOverride?: string,
    fresh = false,
  ): Promise<HaloMacStatus> {
    let request = fresh ? null : inFlight;
    if (request === null) {
      request = sampleBase();
      inFlight = request;
      const clear = () => {
        if (inFlight === request) {
          inFlight = null;
        }
      };
      void request.then(clear, clear);
    }
    const { base } = await request;
    return {
      hostname: labelOverride || NodeOS.hostname(),
      ...base,
    };
  };
}
