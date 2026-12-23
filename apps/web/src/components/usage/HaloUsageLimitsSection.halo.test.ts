import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
  haloHttpQuotaWindowPreferenceKey,
} from "../chat/haloUsageLimitsPreferences.halo";
import { filterHaloUsageLimitsPresentations } from "./HaloUsageLimitsSection.halo";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const envId = EnvironmentId.make("env-local");

function makeProvider(instanceId: string, driver: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-30T11:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

function makeHttpSource(
  id: string,
  quotaAccounts: NonNullable<UsageLimitSourceSnapshot["quotaAccounts"]>,
  extra: Partial<UsageLimitSourceSnapshot> = {},
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(id),
    kind: "http",
    label: `HTTP ${id}`,
    checkedAt: "2026-10-30T11:59:00.000Z",
    accounts: [],
    quotaAccounts,
    ...extra,
  };
}

function makePresentations(
  providers: readonly ServerProvider[],
  usageLimitSources: readonly UsageLimitSourceSnapshot[],
) {
  return new Map([
    [
      envId,
      {
        entry: { target: { label: "Local" } },
        serverConfig: {
          providers,
          usageLimitSources,
        },
      },
    ],
  ]);
}

describe("filterHaloUsageLimitsPresentations HTTP quotaAccounts", () => {
  it("filters HTTP quotaAccounts by exact per-instance source/account/window preference keys", () => {
    const instA = ProviderInstanceId.make("codex-a");
    const instB = ProviderInstanceId.make("codex-b");
    const providers = [makeProvider("codex-a", "codex"), makeProvider("codex-b", "codex")];

    const sharedWindow1 = {
      id: "five_hour",
      kind: "session" as const,
      label: "5-hour",
      usedPercent: 30,
      resetsAt: "2026-10-30T15:00:00.000Z",
    };
    const sharedWindow2 = {
      id: "seven_day",
      kind: "weekly" as const,
      label: "Weekly",
      usedPercent: 50,
      resetsAt: "2026-11-02T00:00:00.000Z",
    };

    const sources = [
      makeHttpSource("src-1", [
        {
          id: "acct-1",
          label: "Account 1 (A)",
          providerInstanceId: instA,
          windows: [sharedWindow1, sharedWindow2],
        },
        {
          id: "acct-1",
          label: "Account 1 (B)",
          providerInstanceId: instB,
          windows: [sharedWindow1, sharedWindow2],
        },
        {
          id: "acct-2",
          label: "Account 2 (A)",
          providerInstanceId: instA,
          windows: [sharedWindow1],
        },
      ]),
      makeHttpSource("src-2", [
        {
          id: "acct-1",
          label: "Account 1 (A, src-2)",
          providerInstanceId: instA,
          windows: [sharedWindow1],
        },
      ]),
    ];

    const hiddenKey = haloHttpQuotaWindowPreferenceKey("codex-a", "src-1", "acct-1", "five_hour");
    const result = filterHaloUsageLimitsPresentations({
      presentations: makePresentations(providers, sources),
      selectedEnvironmentIds: null,
      hiddenProviders: new Set<UsageProviderKind>(),
      prefs: {
        ...DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
        hiddenWindows: [hiddenKey],
      },
      now,
    });

    const filteredSources = result.selected.get(envId)?.serverConfig?.usageLimitSources ?? [];
    expect(filteredSources).toHaveLength(2);

    // Only codex-a / src-1 / acct-1 / five_hour is hidden.
    const src1Accounts = filteredSources[0]?.quotaAccounts ?? [];
    expect(src1Accounts).toHaveLength(3);
    expect(src1Accounts[0]?.windows.map((w) => w.id)).toEqual(["seven_day"]);
    // Same source/account/window on a different providerInstanceId remains untouched.
    expect(src1Accounts[1]?.windows.map((w) => w.id)).toEqual(["five_hour", "seven_day"]);
    // Same instance/source/window on a different accountId remains untouched.
    expect(src1Accounts[2]?.windows.map((w) => w.id)).toEqual(["five_hour"]);
    // Same instance/account/window on a different sourceId remains untouched.
    const src2Accounts = filteredSources[1]?.quotaAccounts ?? [];
    expect(src2Accounts[0]?.windows.map((w) => w.id)).toEqual(["five_hour"]);
  });

  it("drops an HTTP quotaAccount when all its windows are hidden and drops the source when empty", () => {
    const instA = ProviderInstanceId.make("codex-a");
    const providers = [makeProvider("codex-a", "codex")];
    const sources = [
      makeHttpSource("src-1", [
        {
          id: "acct-1",
          label: "Account 1",
          providerInstanceId: instA,
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "5-hour",
              usedPercent: 25,
              resetsAt: "2026-10-30T15:00:00.000Z",
            },
          ],
        },
      ]),
    ];

    const result = filterHaloUsageLimitsPresentations({
      presentations: makePresentations(providers, sources),
      selectedEnvironmentIds: null,
      hiddenProviders: new Set<UsageProviderKind>(),
      prefs: {
        ...DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
        hiddenWindows: [
          haloHttpQuotaWindowPreferenceKey("codex-a", "src-1", "acct-1", "five_hour"),
        ],
      },
      now,
    });

    expect(result.selected.get(envId)?.serverConfig?.usageLimitSources).toEqual([]);
  });

  it("respects hiddenProviders for attached quotaAccounts while keeping unattached accounts and error sources", () => {
    const instCodex = ProviderInstanceId.make("codex-1");
    const providers = [makeProvider("codex-1", "codex")];
    const sources: UsageLimitSourceSnapshot[] = [
      makeHttpSource("src-mixed", [
        {
          id: "attached",
          label: "Codex HTTP",
          providerInstanceId: instCodex,
          windows: [{ id: "w1", kind: "session", label: "5-hour", usedPercent: 10 }],
        },
        {
          id: "unattached",
          label: "Generic HTTP",
          windows: [{ id: "w1", kind: "session", label: "5-hour", usedPercent: 20 }],
        },
      ]),
      {
        id: UsageLimitSourceId.make("src-error"),
        kind: "http",
        label: "Broken HTTP",
        checkedAt: "2026-10-30T11:59:00.000Z",
        accounts: [],
        error: "HTTP 500",
      },
    ];

    const result = filterHaloUsageLimitsPresentations({
      presentations: makePresentations(providers, sources),
      selectedEnvironmentIds: null,
      hiddenProviders: new Set<UsageProviderKind>(["codex"]),
      prefs: DEFAULT_HALO_USAGE_LIMITS_PREFERENCES,
      now,
    });

    const filteredSources = result.selected.get(envId)?.serverConfig?.usageLimitSources ?? [];
    expect(filteredSources).toHaveLength(2);
    expect(filteredSources[0]?.quotaAccounts?.map((a) => a.id)).toEqual(["unattached"]);
    expect(filteredSources[1]?.id).toBe("src-error");
    expect(filteredSources[1]?.error).toBe("HTTP 500");
  });
});
