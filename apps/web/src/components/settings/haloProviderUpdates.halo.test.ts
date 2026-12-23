import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  canHaloUpdateProvider,
  collectHaloActionableProviderUpdates,
  collectHaloEnvironmentCliProviders,
  countHaloPendingProviderUpdates,
  getHaloProviderRestartNotice,
  isHaloProviderBehindLatest,
} from "./HaloProviderUpdatesCard.halo";

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    driver: ProviderDriverKind.make("codex"),
    instanceId: ProviderInstanceId.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    availability: "available",
    version: "1.0.0",
    installedVersion: "1.0.0",
    checkedAt: "2026-12-19T00:00:00.000Z",
    auth: { status: "authenticated" },
    models: [],
    slashCommands: [],
    ...overrides,
  } as ServerProvider;
}

describe("HaloProviderUpdatesCard logic", () => {
  it("sorts actionable/updating rows before manual updates, failures, and up-to-date providers", () => {
    const upToDate = makeProvider({
      driver: ProviderDriverKind.make("pi"),
      instanceId: ProviderInstanceId.make("pi"),
      displayName: "Pi",
      version: "2.0.0",
      installedVersion: "2.0.0",
    });
    const failed = makeProvider({
      driver: ProviderDriverKind.make("opencode"),
      instanceId: ProviderInstanceId.make("opencode"),
      displayName: "OpenCode",
      updateState: {
        status: "failed",
        message: "npm failed",
        output: null,
        startedAt: "2026-12-19T00:00:00.000Z",
        finishedAt: "2026-12-19T00:01:00.000Z",
      },
    });
    const manual = makeProvider({
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claudeAgent"),
      displayName: "Claude Code",
      version: "1.2.0",
      installedVersion: "1.2.0",
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.2.0",
        latestVersion: "1.3.0",
        canUpdate: false,
        canInstallVersion: false,
        updateCommand: "brew upgrade claude",
        checkedAt: null,
        message: null,
      },
    });
    const actionable = makeProvider({
      driver: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex"),
      displayName: "Codex",
      version: "0.9.0",
      installedVersion: "0.9.0",
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "0.9.0",
        latestVersion: "1.0.0",
        canUpdate: true,
        canInstallVersion: true,
        updateCommand: "npm i -g @openai/codex",
        checkedAt: null,
        message: null,
      },
    });

    const entries = collectHaloEnvironmentCliProviders([upToDate, failed, manual, actionable]);
    expect(entries.map((entry) => entry.displayName)).toEqual([
      "Codex",
      "Claude Code",
      "OpenCode",
      "Pi",
    ]);
    expect(entries[0]?.canUpdate).toBe(true);
    expect(entries[0]?.currentVersion).toBe("0.9.0");
    expect(entries[0]?.latestVersion).toBe("1.0.0");
    expect(entries[1]?.manualUpdateOnly).toBe(true);
    expect(countHaloPendingProviderUpdates([upToDate, failed, manual, actionable])).toBe(1);
    expect(
      collectHaloActionableProviderUpdates([upToDate, failed, manual, actionable]),
    ).toHaveLength(1);
  });

  it("deduplicates multiple instances sharing one CLI install and prefers active updates", () => {
    const idleDefault = makeProvider({
      driver: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex"),
      displayName: "Codex Work",
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        canUpdate: true,
        canInstallVersion: true,
        updateCommand: "npm i -g @openai/codex",
        checkedAt: null,
        message: null,
      },
    });
    const runningSecondary = makeProvider({
      driver: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex-personal"),
      displayName: "Codex Personal",
      updateState: {
        status: "running",
        message: "Installing 1.1.0…",
        output: null,
        startedAt: "2026-12-19T00:05:00.000Z",
        finishedAt: null,
      },
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        canUpdate: true,
        canInstallVersion: true,
        updateCommand: "npm i -g @openai/codex",
        checkedAt: null,
        message: null,
      },
    });

    const entries = collectHaloEnvironmentCliProviders([idleDefault, runningSecondary]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.isUpdating).toBe(true);
    expect(entries[0]?.displayName).toBe("Codex");
  });

  it("blocks automatic updates when compatibility advisory marks latest version broken", () => {
    const broken = makeProvider({
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.2.0",
        canUpdate: true,
        canInstallVersion: true,
        updateCommand: "npm i -g @openai/codex",
        checkedAt: null,
        message: null,
      },
      compatibilityAdvisory: {
        status: "broken",
        latestVersionStatus: "broken",
        message: "1.2.0 has a known regression.",
        recommendedVersion: "1.1.0",
        recommendedRange: null,
      },
    });

    expect(isHaloProviderBehindLatest(broken)).toBe(false);
    expect(canHaloUpdateProvider(broken)).toBe(false);
  });

  it("surfaces restart notice when installedVersion advanced past running version", () => {
    const restarted = makeProvider({
      version: "1.0.0",
      installedVersion: "1.1.0",
      updateState: {
        status: "succeeded",
        message: "Restart active sessions to use 1.1.0.",
        output: null,
        startedAt: "2026-12-19T00:00:00.000Z",
        finishedAt: "2026-12-19T00:01:00.000Z",
      },
    });

    expect(getHaloProviderRestartNotice(restarted)).toBe("Restart active sessions to use 1.1.0.");
  });
});
