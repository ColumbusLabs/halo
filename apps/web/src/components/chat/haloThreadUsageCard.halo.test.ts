import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterHaloUsageCards,
  haloUsageProviders,
  haloUsageReadingsOutdated,
  haloUsageReserve,
  haloUsageRingRow,
  haloUsageRows,
  haloUsageTone,
} from "./haloThreadUsageRows.halo";
import {
  DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
  haloUsageWindowPreferenceKey,
  isFiveHourUsageWindow,
  moveHaloUsageProviderOrder,
  setHaloFiveHourWindowsHidden,
} from "./haloUsageLimitsPreferences.halo";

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

  it("draws no pool windows once every hub reading is stale", () => {
    expect(haloUsageRows({ kind: "stale" }, [], now)).toEqual([]);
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

describe("Halo usage card providers", () => {
  const driverOrder = [ProviderDriverKind.make("codex"), ProviderDriverKind.make("claudeAgent")];
  const provider = (id: string, overrides: Partial<ServerProvider> = {}): ServerProvider => ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-30T11:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: "2026-10-30T11:59:00.000Z", windows: [session] },
    ...overrides,
  });
  const listed = (providers: ServerProvider[], currentInstanceId: string | null) =>
    haloUsageProviders({
      currentInstanceId:
        currentInstanceId === null ? null : ProviderInstanceId.make(currentInstanceId),
      model: null,
      providers,
      sources: [],
      now,
      driverOrder,
    }).map((card) => card.provider.instanceId);

  it("lists every provider, the thread's first", () => {
    const providers = [provider("claudeAgent"), provider("codex")];
    expect(listed(providers, "claudeAgent")).toEqual(["claudeAgent", "codex"]);
    expect(listed(providers, null)).toEqual(["codex", "claudeAgent"]);
  });

  it("skips disabled providers and those with no windows", () => {
    const providers = [
      provider("claudeAgent"),
      provider("codex", { enabled: false }),
      provider("grok", { usageLimits: { checkedAt: "2026-10-30T11:59:00.000Z", windows: [] } }),
    ];
    expect(listed(providers, "codex")).toEqual(["claudeAgent"]);
  });

  it("draws one card for an account two instances share, keeping the thread's", () => {
    const auth = { status: "authenticated" as const, email: "dev@example.com" };
    const providers = [
      provider("codex", { auth }),
      provider("codex", {
        instanceId: ProviderInstanceId.make("codex-work"),
        auth: { ...auth, email: "Dev@example.com" },
      }),
    ];
    expect(listed(providers, "codex-work")).toEqual(["codex-work"]);
  });

  it("still asks for a fresh reading when every window has reset since an old one", () => {
    const checkedAt = "2026-10-30T10:00:00.000Z";
    const spent = { ...session, usedPercent: 100, resetsAt: "2026-10-30T11:00:00.000Z" };
    const providers = [provider("codex", { usageLimits: { checkedAt, windows: [spent] } })];
    const input = { currentInstanceId: null, model: null, providers, sources: [], now };
    expect(haloUsageProviders({ ...input, driverOrder })).toEqual([]);
    expect(haloUsageReadingsOutdated(input)).toBe(true);
    expect(
      haloUsageReadingsOutdated({ ...input, providers: [provider("codex", { enabled: false })] }),
    ).toBe(false);
  });

  it("detects five-hour windows across providers and label formats", () => {
    expect(isFiveHourUsageWindow(session)).toBe(true);
    expect(
      isFiveHourUsageWindow({
        id: "primary",
        kind: "session",
        label: "Primary",
        windowDurationMins: 300,
      }),
    ).toBe(true);
    expect(
      isFiveHourUsageWindow({
        id: "gemini-5h",
        kind: "other",
        label: "Gemini Models · 5-hour",
      }),
    ).toBe(true);
    expect(isFiveHourUsageWindow(weekly)).toBe(false);
  });

  it("filters hidden windows, hides 5-hour windows, reorders providers, and drops empty cards", () => {
    const claude = provider("claudeAgent", {
      usageLimits: { checkedAt: "2026-10-30T11:59:00.000Z", windows: [session, weekly] },
    });
    const codex = provider("codex", {
      usageLimits: { checkedAt: "2026-10-30T11:59:00.000Z", windows: [session] },
    });
    const cards = haloUsageProviders({
      currentInstanceId: ProviderInstanceId.make("claudeAgent"),
      model: null,
      providers: [codex, claude],
      sources: [],
      now,
      driverOrder,
    });

    expect(
      filterHaloUsageCards(cards, DEFAULT_HALO_USAGE_LIMITS_PREFERENCES).map(
        (c) => c.provider.instanceId,
      ),
    ).toEqual(["claudeAgent", "codex"]);

    const hiddenSessionKey = haloUsageWindowPreferenceKey("claudeAgent", "five_hour");
    const withHiddenClaudeSession = filterHaloUsageCards(cards, {
      providerOrder: [],
      hiddenWindows: [hiddenSessionKey],
    });
    expect(withHiddenClaudeSession[0]?.rows.map((r) => r.key)).toEqual(["seven_day"]);
    expect(withHiddenClaudeSession[0]?.ringRow.key).toBe("seven_day");

    const hiddenFiveHours = setHaloFiveHourWindowsHidden([], cards, true);
    const withoutFiveHours = filterHaloUsageCards(cards, {
      providerOrder: [],
      hiddenWindows: hiddenFiveHours,
    });
    expect(withoutFiveHours.map((c) => c.provider.instanceId)).toEqual(["claudeAgent"]);
    expect(withoutFiveHours[0]?.rows.map((r) => r.key)).toEqual(["seven_day"]);

    const reordered = filterHaloUsageCards(cards, {
      providerOrder: moveHaloUsageProviderOrder(["claudeAgent", "codex"], [], 1, 0),
      hiddenWindows: [],
    });
    expect(reordered.map((c) => c.provider.instanceId)).toEqual(["codex", "claudeAgent"]);
  });
});
