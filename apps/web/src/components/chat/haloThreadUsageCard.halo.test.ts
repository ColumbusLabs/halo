import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  haloUsageReserve,
  haloUsageRingRow,
  haloUsageRows,
  haloUsageTone,
} from "./haloThreadUsageRows.halo";

const now = Date.parse("2026-10-30T12:00:00.000Z");

// Halfway through five hours, so an even pace would have half left.
const session: ServerProviderUsageWindow = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-10-30T14:30:00.000Z",
};
const weekly: ServerProviderUsageWindow = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 90,
  windowDurationMins: 10_080,
  resetsAt: "2026-11-02T00:00:00.000Z",
};

function instance(limits: Partial<ServerProviderUsageLimits> = {}) {
  return {
    kind: "instance" as const,
    limits: { checkedAt: "2026-10-30T11:59:00.000Z", windows: [weekly, session], ...limits },
  };
}

describe("Halo usage card rows", () => {
  it("compares each window with an even pace", () => {
    const rows = haloUsageRows(instance(), [], now);
    const [week, five] = rows;
    expect(five!.remaining).toBe(60);
    expect(five!.evenPace).toBe(50);
    expect(haloUsageReserve(five!)).toBe(10);
    // 10% left with about 38% of the week to go.
    expect(haloUsageReserve(week!)).toBeLessThan(0);
    expect(haloUsageRingRow(rows)).toBe(five);
  });

  it.each([
    { case: "the reading is old", checkedAt: "2026-10-30T11:00:00.000Z", window: session },
    {
      case: "the window has reset since",
      checkedAt: "2026-10-30T11:59:00.000Z",
      window: { ...session, resetsAt: "2026-10-30T11:00:00.000Z" },
    },
  ])("names no pace when $case", ({ checkedAt, window }) => {
    const [row] = haloUsageRows(instance({ checkedAt, windows: [window] }), [], now);
    expect(row!.evenPace).toBeNull();
    expect(haloUsageReserve(row!)).toBeNull();
  });

  it("rings the week once an exhausted session has reset", () => {
    const spent = { ...session, usedPercent: 100, resetsAt: "2026-10-30T11:00:00.000Z" };
    const rows = haloUsageRows(instance({ windows: [weekly, spent] }), [], now);
    expect(haloUsageRingRow(rows)?.kind).toBe("weekly");
  });

  it.each([
    { case: "wait for permission", limits: { needsUsageAccess: true as const } },
    { case: "could not be read", limits: { unavailable: { reason: "probeFailed" as const } } },
  ])("draws no windows for limits that $case", ({ limits }) => {
    expect(haloUsageRows(instance(limits), [], now)).toEqual([]);
  });

  it.each([
    { remaining: 100, tone: null },
    { remaining: 26, tone: null },
    { remaining: 25, tone: "warning" },
    { remaining: 11, tone: "warning" },
    { remaining: 10, tone: "danger" },
    { remaining: 0, tone: "danger" },
  ])("tones $remaining% left as $tone", ({ remaining, tone }) => {
    expect(haloUsageTone(remaining)).toBe(tone);
  });
});
