import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  canHaloUpdateProvider,
  collectHaloActionableProviderUpdates,
  collectHaloEnvironmentCliProviders,
  countHaloPendingProviderUpdates,
  getHaloProviderRestartNotice,
  isHaloProviderBehindLatest,
  isHaloProviderUpdateActive,
  providerCliInstallKey,
} from "./haloProviderUpdatesLogic.halo";

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "driver" | "instanceId"> & {
    readonly driver?: string;
    readonly instanceId?: string;
  } = {},
): ServerProvider {
  const { driver: driverInput, instanceId: instanceIdInput, ...rest } = overrides;
  const driver = ProviderDriverKind.make(driverInput ?? "claudeAgent");
  const instanceId = ProviderInstanceId.make(instanceIdInput ?? driver);
  return {
    instanceId,
    driver,
    displayName: overrides.displayName ?? "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

const behindAdvisory = {
  status: "behind_latest" as const,
  currentVersion: "1.0.0",
  latestVersion: "1.2.0",
  updateCommand: "npm i -g @anthropic-ai/claude-code",
  canUpdate: true,
  checkedAt: "2026-10-25T00:00:00.000Z",
  message: null,
};

describe("haloProviderUpdatesLogic", () => {
  it("detects actionable updates and rejects disabled, uninstalled, unavailable, manual-only, incompatible, active, and policy-disallowed providers", () => {
    const actionable = makeProvider({ versionAdvisory: behindAdvisory });
    expect(canHaloUpdateProvider(actionable)).toBe(true);
    expect(isHaloProviderBehindLatest(actionable)).toBe(true);
    expect(countHaloPendingProviderUpdates([actionable])).toBe(1);

    const disabled = makeProvider({ enabled: false, versionAdvisory: behindAdvisory });
    const uninstalled = makeProvider({ installed: false, versionAdvisory: behindAdvisory });
    const unavailable = makeProvider({
      availability: "unavailable",
      versionAdvisory: behindAdvisory,
    });
    const manualOnly = makeProvider({
      versionAdvisory: { ...behindAdvisory, canUpdate: false },
    });
    const noLatestVersion = makeProvider({
      versionAdvisory: { ...behindAdvisory, latestVersion: null },
    });
    const brokenCompat = makeProvider({
      versionAdvisory: behindAdvisory,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus: "broken",
        message: "Latest version is broken",
        recommendedVersion: null,
        recommendedRange: null,
      },
    });
    const unsupportedCompat = makeProvider({
      versionAdvisory: behindAdvisory,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus: "unsupported",
        message: "Latest version is unsupported",
        recommendedVersion: null,
        recommendedRange: null,
      },
    });
    const running = makeProvider({
      versionAdvisory: behindAdvisory,
      updateState: {
        status: "running",
        startedAt: "2026-10-25T00:01:00.000Z",
        finishedAt: null,
        message: "Updating…",
        output: null,
      },
    });
    const queued = makeProvider({
      versionAdvisory: behindAdvisory,
      updateState: {
        status: "queued",
        startedAt: null,
        finishedAt: null,
        message: "Queued",
        output: null,
      },
    });

    for (const candidate of [
      disabled,
      uninstalled,
      unavailable,
      manualOnly,
      noLatestVersion,
      brokenCompat,
      unsupportedCompat,
      running,
      queued,
    ]) {
      expect(canHaloUpdateProvider(candidate)).toBe(false);
    }

    expect(isHaloProviderUpdateActive(running)).toBe(true);
    expect(isHaloProviderUpdateActive(queued)).toBe(true);
    expect(isHaloProviderUpdateActive(actionable)).toBe(false);

    const policy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: {
        providers: {
          allowedDrivers: [ProviderDriverKind.make("codex")],
        },
      },
    };
    expect(countHaloPendingProviderUpdates([actionable], policy)).toBe(0);
    expect(collectHaloEnvironmentCliProviders([actionable], policy)).toEqual([]);
  });

  it("collapses sibling accounts sharing the same CLI binary into one entry using the driver display name", () => {
    const primary = makeProvider({
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      displayName: "Personal Claude",
      versionAdvisory: behindAdvisory,
    });
    const work = makeProvider({
      driver: "claudeAgent",
      instanceId: "claude-work",
      displayName: "Work Claude",
      versionAdvisory: behindAdvisory,
    });

    expect(providerCliInstallKey(primary)).toBe(providerCliInstallKey(work));

    const entries = collectHaloEnvironmentCliProviders([work, primary]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.displayName).toBe("Claude");
    expect(entries[0]?.provider.instanceId).toBe("claudeAgent");
    expect(countHaloPendingProviderUpdates([work, primary])).toBe(1);
  });

  it("keeps distinct custom-binary update commands and distinct acpRegistry instances separate", () => {
    const codexDefault = makeProvider({
      driver: "codex",
      instanceId: "codex",
      displayName: "Codex",
      versionAdvisory: {
        ...behindAdvisory,
        updateCommand: "npm i -g @openai/codex",
      },
    });
    const codexCustom = makeProvider({
      driver: "codex",
      instanceId: "codex-custom",
      displayName: "Codex Canary",
      versionAdvisory: {
        ...behindAdvisory,
        updateCommand: "brew upgrade codex-canary",
      },
    });
    const acpOne = makeProvider({
      driver: "acpRegistry",
      instanceId: "acp-one",
      displayName: "Agent One",
      versionAdvisory: { ...behindAdvisory, updateCommand: null },
    });
    const acpTwo = makeProvider({
      driver: "acpRegistry",
      instanceId: "acp-two",
      displayName: "Agent Two",
      versionAdvisory: { ...behindAdvisory, updateCommand: null },
    });

    const entries = collectHaloEnvironmentCliProviders([codexDefault, codexCustom, acpOne, acpTwo]);
    expect(entries).toHaveLength(4);
    expect(entries.map((entry) => entry.displayName)).toEqual([
      "Codex",
      "Codex Canary",
      "Agent One",
      "Agent Two",
    ]);
  });

  it("selects representative instance in priority order: active > latest finishedAt > default instance > latest checkedAt", () => {
    const defaultOlder = makeProvider({
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      displayName: "Claude Default",
      checkedAt: "2026-10-25T00:00:00.000Z",
      versionAdvisory: behindAdvisory,
    });
    const secondaryNewerChecked = makeProvider({
      driver: "claudeAgent",
      instanceId: "claude-work",
      displayName: "Claude Work",
      checkedAt: "2026-10-25T00:05:00.000Z",
      versionAdvisory: behindAdvisory,
    });
    // Default wins over newer checkedAt when neither is active or has non-idle finishedAt.
    expect(
      collectHaloEnvironmentCliProviders([secondaryNewerChecked, defaultOlder])[0]?.provider
        .instanceId,
    ).toBe("claudeAgent");

    // When both are non-default, latest checkedAt wins.
    const secondaryOlder = makeProvider({
      driver: "claudeAgent",
      instanceId: "claude-personal",
      displayName: "Claude Personal",
      checkedAt: "2026-10-25T00:01:00.000Z",
      versionAdvisory: behindAdvisory,
    });
    expect(
      collectHaloEnvironmentCliProviders([secondaryOlder, secondaryNewerChecked])[0]?.provider
        .instanceId,
    ).toBe("claude-work");

    // Latest non-idle finishedAt beats default instance.
    const secondaryFinished = makeProvider({
      ...secondaryNewerChecked,
      updateState: {
        status: "failed",
        startedAt: "2026-10-25T00:06:00.000Z",
        finishedAt: "2026-10-25T00:07:00.000Z",
        message: "Permission denied",
        output: null,
      },
    });
    const defaultEarlierFinished = makeProvider({
      ...defaultOlder,
      updateState: {
        status: "succeeded",
        startedAt: "2026-10-25T00:02:00.000Z",
        finishedAt: "2026-10-25T00:03:00.000Z",
        message: null,
        output: null,
      },
    });
    expect(
      collectHaloEnvironmentCliProviders([defaultEarlierFinished, secondaryFinished])[0]?.provider
        .instanceId,
    ).toBe("claude-work");

    // Active queued/running beats finishedAt and default instance.
    const thirdActive = makeProvider({
      driver: "claudeAgent",
      instanceId: "claude-beta",
      displayName: "Claude Beta",
      checkedAt: "2026-10-25T00:00:00.000Z",
      versionAdvisory: behindAdvisory,
      updateState: {
        status: "running",
        startedAt: "2026-10-25T00:08:00.000Z",
        finishedAt: null,
        message: "Updating…",
        output: null,
      },
    });
    expect(
      collectHaloEnvironmentCliProviders([
        defaultEarlierFinished,
        secondaryFinished,
        thirdActive,
      ])[0]?.provider.instanceId,
    ).toBe("claude-beta");
  });

  it("sorts entries by priority: actionable/updating, manual-only, failed/unchanged, then up-to-date", () => {
    const current = makeProvider({
      driver: "pi",
      instanceId: "pi",
      displayName: "Pi",
      versionAdvisory: { ...behindAdvisory, status: "current", latestVersion: "1.0.0" },
    });
    const failed = makeProvider({
      driver: "kiro",
      instanceId: "kiro",
      displayName: "Kiro",
      versionAdvisory: { ...behindAdvisory, status: "current", latestVersion: "1.0.0" },
      updateState: {
        status: "failed",
        startedAt: "2026-10-25T00:01:00.000Z",
        finishedAt: "2026-10-25T00:02:00.000Z",
        message: "Failed",
        output: null,
      },
    });
    const manualOnly = makeProvider({
      driver: "fx",
      instanceId: "fx",
      displayName: "fx",
      versionAdvisory: { ...behindAdvisory, canUpdate: false },
    });
    const updating = makeProvider({
      driver: "codex",
      instanceId: "codex",
      displayName: "Codex",
      versionAdvisory: behindAdvisory,
      updateState: {
        status: "running",
        startedAt: "2026-10-25T00:03:00.000Z",
        finishedAt: null,
        message: "Updating…",
        output: null,
      },
    });
    const actionable = makeProvider({
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      displayName: "Claude",
      versionAdvisory: behindAdvisory,
    });

    const sorted = collectHaloEnvironmentCliProviders([
      current,
      failed,
      manualOnly,
      updating,
      actionable,
    ]);
    expect(sorted.map((entry) => entry.provider.driver)).toEqual([
      "codex",
      "claudeAgent",
      "fx",
      "kiro",
      "pi",
    ]);
    expect(
      collectHaloActionableProviderUpdates([current, failed, manualOnly, updating, actionable]).map(
        (entry) => entry.provider.driver,
      ),
    ).toEqual(["claudeAgent"]);
  });

  it("returns restart notice only when succeeded and installedVersion differs from running version", () => {
    expect(
      getHaloProviderRestartNotice({
        version: "1.0.0",
        installedVersion: "1.2.0",
        updateState: {
          status: "succeeded",
          startedAt: null,
          finishedAt: "2026-10-25T00:02:00.000Z",
          message: "Restart OpenCode to use v1.2.0.",
          output: null,
        },
      }),
    ).toBe("Restart OpenCode to use v1.2.0.");

    expect(
      getHaloProviderRestartNotice({
        version: "1.2.0",
        installedVersion: "1.2.0",
        updateState: {
          status: "succeeded",
          startedAt: null,
          finishedAt: "2026-10-25T00:02:00.000Z",
          message: "Updated",
          output: null,
        },
      }),
    ).toBeNull();
  });

  it("prefers live installedVersion and version over cached versionAdvisory.currentVersion", () => {
    const [entry] = collectHaloEnvironmentCliProviders([
      makeProvider({
        driver: "opencode",
        version: "1.1.0",
        installedVersion: "1.2.0",
        versionAdvisory: {
          status: "current",
          currentVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateCommand: null,
          canUpdate: true,
          checkedAt: "2026-10-25T00:00:00.000Z",
          message: null,
        },
      }),
    ]);
    expect(entry?.currentVersion).toBe("1.2.0");
  });
});
