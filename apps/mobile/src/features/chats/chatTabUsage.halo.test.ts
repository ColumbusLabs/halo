import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { httpWindowPreferenceKey, poolWindowPreferenceKey } from "../usage/usageLimitsPreferences";
import {
  selectChatTabHeaderUsage,
  type ChatTabUsagePresentation,
  type ChatTabUsageThread,
} from "./chatTabUsage.halo";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const FRESH = "2026-06-01T11:55:00.000Z";
const STALE = "2026-06-01T11:30:00.000Z";
const FUTURE = "2026-06-01T15:00:00.000Z";

function makeProvider(
  overrides: Partial<ServerProvider> & {
    readonly windows?: readonly ServerProviderUsageWindow[];
    readonly limitsCheckedAt?: string;
  },
): ServerProvider {
  const { windows, limitsCheckedAt, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: FRESH,
    models: [],
    slashCommands: [],
    skills: [],
    ...(windows
      ? {
          usageLimits: {
            checkedAt: limitsCheckedAt ?? FRESH,
            windows: [...windows],
          },
        }
      : {}),
    ...rest,
  } as unknown as ServerProvider;
}

function makePresentation(input: {
  label?: string;
  phase?: "connected" | "offline";
  providers?: readonly ServerProvider[];
  usageLimitSources?: UsageLimitSourceSnapshots;
  defaultModelSelection?: ModelSelection | null;
  haloModelPresets?: ReadonlyArray<{ isDefault?: boolean; selection: ModelSelection }>;
  nullConfig?: boolean;
}): ChatTabUsagePresentation {
  return {
    entry: { target: { label: input.label ?? "Mac" } },
    connection: { phase: input.phase ?? "connected" },
    serverConfig: input.nullConfig
      ? null
      : {
          providers: input.providers ?? [],
          usageLimitSources: input.usageLimitSources,
          settings: {
            defaultModelSelection: input.defaultModelSelection ?? null,
            haloModelPresets: input.haloModelPresets ?? null,
          },
        },
  };
}

describe("selectChatTabHeaderUsage", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");
  const codexId = ProviderInstanceId.make("codex");
  const claudeId = ProviderInstanceId.make("claudeAgent");

  const codexProvider = makeProvider({
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    windows: [
      {
        id: "primary",
        kind: "session",
        label: "5-hour",
        usedPercent: 25,
        windowDurationMins: 300,
        resetsAt: FUTURE,
      },
    ],
  });

  const claudeProvider = makeProvider({
    instanceId: claudeId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    windows: [
      {
        id: "session",
        kind: "session",
        label: "5-hour",
        usedPercent: 40,
        windowDurationMins: 300,
        resetsAt: FUTURE,
      },
    ],
  });

  it("prefers stickyModelSelection over recent thread, default preset, and defaultModelSelection", () => {
    const presentations = new Map([
      [
        envA,
        makePresentation({
          providers: [codexProvider, claudeProvider],
          haloModelPresets: [
            { isDefault: true, selection: { instanceId: claudeId, model: "claude-sonnet-4-6" } },
          ],
          defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        }),
      ],
    ]);
    const threads: ChatTabUsageThread[] = [
      {
        environmentId: envA,
        modelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        updatedAt: "2026-06-01T11:50:00.000Z",
        archivedAt: null,
      },
    ];

    const result = selectChatTabHeaderUsage({
      presentations,
      threads,
      stickyModelSelection: { instanceId: codexId, model: "gpt-5.4" },
      preferredEnvironmentId: envA,
      now: NOW,
    });

    expect(result).toEqual({
      usage: { percent: 75, windowLabel: "5-hour", driver: "codex" },
      refreshEnvironmentIds: [],
    });
  });

  it("keeps the last opened chat's provider and environment over the last picked model", () => {
    const result = selectChatTabHeaderUsage({
      presentations: new Map([
        [envA, makePresentation({ providers: [codexProvider] })],
        [envB, makePresentation({ providers: [codexProvider, claudeProvider] })],
      ]),
      threads: [
        {
          environmentId: envB,
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          updatedAt: FRESH,
          archivedAt: null,
        },
      ],
      stickyModelSelection: { instanceId: codexId, model: "gpt-5.4" },
      preferredEnvironmentId: envA,
      lastOpenedChatModel: {
        environmentId: envB,
        instanceId: claudeId,
        model: "claude-sonnet-4-6",
      },
      now: NOW,
    });

    expect(result.usage).toEqual({ percent: 60, windowLabel: "5-hour", driver: "claudeAgent" });
  });

  it("uses the last picked model once the last opened chat's provider is gone", () => {
    const result = selectChatTabHeaderUsage({
      presentations: new Map([[envA, makePresentation({ providers: [codexProvider] })]]),
      threads: [],
      stickyModelSelection: { instanceId: codexId, model: "gpt-5.4" },
      lastOpenedChatModel: {
        environmentId: envA,
        instanceId: claudeId,
        model: "claude-sonnet-4-6",
      },
      now: NOW,
    });

    expect(result.usage).toEqual({ percent: 75, windowLabel: "5-hour", driver: "codex" });
  });

  it("falls back to most recent non-archived thread, then default Halo preset, then defaultModelSelection", () => {
    const presentations = new Map([
      [
        envA,
        makePresentation({
          providers: [codexProvider, claudeProvider],
          haloModelPresets: [
            { isDefault: true, selection: { instanceId: codexId, model: "gpt-5.4" } },
          ],
          defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        }),
      ],
    ]);

    const withThreads = selectChatTabHeaderUsage({
      presentations,
      threads: [
        {
          environmentId: envA,
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          updatedAt: "2026-06-01T11:59:00.000Z",
          archivedAt: "2026-06-01T11:59:30.000Z",
        },
        {
          environmentId: envA,
          modelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
          updatedAt: "2026-06-01T11:50:00.000Z",
          archivedAt: null,
        },
        {
          environmentId: envA,
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          createdAt: "2026-06-01T10:00:00.000Z",
          archivedAt: null,
        },
      ],
      now: NOW,
    });
    expect(withThreads.usage).toEqual({
      percent: 60,
      windowLabel: "5-hour",
      driver: "claudeAgent",
    });

    const withPreset = selectChatTabHeaderUsage({
      presentations,
      threads: [],
      now: NOW,
    });
    expect(withPreset.usage).toEqual({ percent: 75, windowLabel: "5-hour", driver: "codex" });

    const withServerDefault = selectChatTabHeaderUsage({
      presentations: new Map([
        [
          envA,
          makePresentation({
            providers: [codexProvider, claudeProvider],
            defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
          }),
        ],
      ]),
      threads: [],
      now: NOW,
    });
    expect(withServerDefault.usage).toEqual({
      percent: 60,
      windowLabel: "5-hour",
      driver: "claudeAgent",
    });
  });

  it("checks preferredEnvironmentId first and falls back across ordered environments with threads when primary has no matching model", () => {
    const presentations = new Map([
      [envA, makePresentation({ label: "Offline Mac", phase: "offline", nullConfig: true })],
      [
        envB,
        makePresentation({
          label: "Studio",
          phase: "connected",
          providers: [codexProvider],
        }),
      ],
    ]);

    const result = selectChatTabHeaderUsage({
      presentations,
      threads: [
        {
          environmentId: envB,
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          updatedAt: FRESH,
          archivedAt: null,
        },
      ],
      preferredEnvironmentId: envA,
      now: NOW,
    });

    expect(result).toEqual({
      usage: { percent: 75, windowLabel: "5-hour", driver: "codex" },
      refreshEnvironmentIds: [],
    });
  });

  it("falls back to ordered pool and HTTP sections respecting providerOrder and hiddenWindows", () => {
    const claudeWithWeeklyOnly = makeProvider({
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 30,
          windowDurationMins: 300,
          resetsAt: FUTURE,
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 10,
          windowDurationMins: 10_080,
          resetsAt: FUTURE,
        },
      ],
    });
    const presentations = new Map([
      [
        envA,
        makePresentation({
          providers: [codexProvider, claudeWithWeeklyOnly],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("agy-http"),
              kind: "http",
              label: "Antigravity",
              checkedAt: FRESH,
              accounts: [],
              quotaAccounts: [
                {
                  id: "acct-1",
                  label: "Main",
                  windows: [
                    {
                      id: "gemini-5h",
                      kind: "session",
                      label: "Gemini 5h",
                      usedPercent: 12,
                      resetsAt: FUTURE,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    ]);

    const hidden = new Set([
      poolWindowPreferenceKey(ProviderDriverKind.make("claudeAgent"), {
        kind: "session",
        id: "session",
      }),
    ]);

    const orderedToClaude = selectChatTabHeaderUsage({
      presentations,
      threads: [],
      providerOrder: ["driver:claudeAgent", "http:agy-http", "driver:codex"],
      hiddenWindows: hidden,
      now: NOW,
    });
    expect(orderedToClaude).toEqual({
      usage: { percent: 90, windowLabel: "Weekly", driver: "claudeAgent" },
      refreshEnvironmentIds: [],
    });

    const orderedToHttp = selectChatTabHeaderUsage({
      presentations,
      threads: [],
      providerOrder: ["http:agy-http", "driver:codex"],
      now: NOW,
    });
    expect(orderedToHttp).toEqual({
      usage: { percent: 88, windowLabel: "Gemini 5h", driver: "antigravity" },
      refreshEnvironmentIds: [],
    });

    const hiddenHttp = new Set([
      httpWindowPreferenceKey("agy-http", "acct-1", { kind: "session", id: "gemini-5h" }),
    ]);
    const fallsThroughToCodex = selectChatTabHeaderUsage({
      presentations,
      threads: [],
      providerOrder: ["http:agy-http", "driver:codex"],
      hiddenWindows: hiddenHttp,
      now: NOW,
    });
    expect(fallsThroughToCodex).toEqual({
      usage: { percent: 75, windowLabel: "5-hour", driver: "codex" },
      refreshEnvironmentIds: [],
    });
  });

  it("requests automatic refresh on connected environments when preferred model window is stale or no fresh window exists", () => {
    const staleCodex = makeProvider({
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      limitsCheckedAt: STALE,
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "5-hour",
          usedPercent: 25,
          windowDurationMins: 300,
          resetsAt: FUTURE,
        },
      ],
    });
    const staleClaude = makeProvider({
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      limitsCheckedAt: STALE,
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 40,
          windowDurationMins: 300,
          resetsAt: FUTURE,
        },
      ],
    });

    const result = selectChatTabHeaderUsage({
      presentations: new Map([
        [envA, makePresentation({ phase: "connected", providers: [staleCodex] })],
        [envB, makePresentation({ phase: "offline", providers: [staleClaude] })],
      ]),
      threads: [
        {
          environmentId: envA,
          modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          updatedAt: FRESH,
          archivedAt: null,
        },
      ],
      preferredEnvironmentId: envA,
      now: NOW,
    });

    expect(result).toEqual({
      usage: null,
      refreshEnvironmentIds: [envA],
    });
  });

  it("returns weekly fallback while still requesting refresh when preferred 5-hour window is outdated", () => {
    const codexWeeklyOnlyFresh = makeProvider({
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      windows: [
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 20,
          windowDurationMins: 10_080,
          resetsAt: FUTURE,
        },
      ],
    });
    const result = selectChatTabHeaderUsage({
      presentations: new Map([
        [
          envA,
          makePresentation({
            phase: "connected",
            providers: [
              {
                ...codexWeeklyOnlyFresh,
                usageLimits: {
                  checkedAt: FRESH,
                  windows: [
                    {
                      id: "primary",
                      kind: "session",
                      label: "5-hour",
                      usedPercent: 10,
                      windowDurationMins: 300,
                      resetsAt: "2026-06-01T11:50:00.000Z",
                    },
                    ...codexWeeklyOnlyFresh.usageLimits!.windows,
                  ],
                },
              },
            ],
          }),
        ],
      ]),
      threads: [],
      stickyModelSelection: { instanceId: codexId, model: "gpt-5.4" },
      now: NOW,
    });

    expect(result).toEqual({
      usage: { percent: 80, windowLabel: "Weekly", driver: "codex" },
      refreshEnvironmentIds: [envA],
    });
  });

  it("refreshes connected environments when a fallback section shows a weekly window because its 5-hour window expired", () => {
    const expiredSessionFreshWeekly = makeProvider({
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 15,
          windowDurationMins: 300,
          resetsAt: "2026-06-01T11:50:00.000Z",
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 35,
          windowDurationMins: 10_080,
          resetsAt: FUTURE,
        },
      ],
    });

    const result = selectChatTabHeaderUsage({
      presentations: new Map([
        [envA, makePresentation({ phase: "connected", providers: [expiredSessionFreshWeekly] })],
      ]),
      threads: [],
      now: NOW,
    });

    expect(result).toEqual({
      usage: { percent: 65, windowLabel: "Weekly", driver: "claudeAgent" },
      refreshEnvironmentIds: [envA],
    });
  });
});
