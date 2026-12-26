import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HaloMacStatus } from "@t3tools/contracts/haloMacAgent.halo";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildMacControlTargets,
  createMacSelectionGuard,
  dedupeMacAgentEntries,
  extractTailscaleHostname,
  macCredentialKey,
  macEnvironmentKey,
  macManualUrlKey,
  macTargetReconnectEnvironmentIds,
  readMacTargetStatus,
  removeMacAgentEntry,
  resolveMacAgentCredentialsForEnvironment,
  resolveSelectedMacTarget,
  runMacTargetAppAction,
  syncAutoMacAgentEntry,
  syncDiscoveredMacAgents,
  upsertManualMacAgentEntry,
  type SavedMacAgentCredentials,
  type StoredMacAgentRecord,
} from "./haloMacControl.halo.ts";

const MACBOOK_ENV = EnvironmentId.make("env-macbook");
const STUDIO_ENV = EnvironmentId.make("env-studio");
const LINUX_ENV = EnvironmentId.make("env-linux");

const MACBOOK_MANUAL: SavedMacAgentCredentials = {
  baseUrl: "https://macbook.tail1234.ts.net/_halo-mac",
  token: "macbook-secret-token-0123456789abcdef",
  label: "MacBook Pro",
  source: "manual",
};

const STUDIO_AUTO: SavedMacAgentCredentials = {
  baseUrl: "https://studio.tail1234.ts.net/_halo-mac",
  token: "studio-secret-token-fedcba9876543210",
  label: "Mac Studio",
  environmentId: STUDIO_ENV,
  source: "auto",
};

function emptyRecord(): StoredMacAgentRecord {
  return { entries: [], selectedKey: null, dismissedTokenHashes: [] };
}

describe("haloMacControl.halo", () => {
  it("computes stable identity keys by environmentId or normalized URL for manual entries", () => {
    expect(macCredentialKey(STUDIO_AUTO)).toBe(`env:${STUDIO_ENV}`);
    expect(macCredentialKey(MACBOOK_MANUAL)).toBe("url:https://macbook.tail1234.ts.net/_halo-mac");
    expect(macManualUrlKey("HTTPS://MacBook.Tail1234.ts.net/")).toBe(
      "url:https://macbook.tail1234.ts.net/_halo-mac",
    );
    expect(extractTailscaleHostname("https://MacBook.Tail1234.ts.net:3773/ws")).toBe(
      "macbook.tail1234.ts.net",
    );
    expect(extractTailscaleHostname("http://192.168.1.50:3773")).toBeNull();
  });

  it("preserves manual MacBook while syncing Studio and avoids duplicates", () => {
    const manualSaved = upsertManualMacAgentEntry(emptyRecord(), MACBOOK_MANUAL, "hash-mb");
    expect(manualSaved.record.entries).toEqual([MACBOOK_MANUAL]);
    expect(manualSaved.record.selectedKey).toBe(macManualUrlKey(MACBOOK_MANUAL.baseUrl));

    // Syncing Studio adds Studio without clobbering MacBook or yanking selection.
    const syncedStudio = syncAutoMacAgentEntry(manualSaved.record, STUDIO_AUTO, "hash-studio");
    expect(syncedStudio.changed).toBe(true);
    expect(syncedStudio.record.entries).toEqual([MACBOOK_MANUAL, STUDIO_AUTO]);
    expect(syncedStudio.record.selectedKey).toBe(macManualUrlKey(MACBOOK_MANUAL.baseUrl));

    // Syncing MacBook's server with the exact same URL keeps the manual token/source and links
    // environmentId without creating a duplicate entry, migrating selectedKey cleanly.
    const syncedMacBook = syncAutoMacAgentEntry(
      syncedStudio.record,
      {
        baseUrl: MACBOOK_MANUAL.baseUrl,
        token: "auto-token-should-not-overwrite-manual",
        label: "Server MacBook Label",
        environmentId: MACBOOK_ENV,
        source: "auto",
      },
      "hash-mb-auto",
    );
    expect(syncedMacBook.changed).toBe(true);
    expect(syncedMacBook.record.entries).toHaveLength(2);
    expect(syncedMacBook.record.entries[0]).toEqual({
      ...MACBOOK_MANUAL,
      environmentId: MACBOOK_ENV,
    });
    expect(syncedMacBook.record.selectedKey).toBe(macEnvironmentKey(MACBOOK_ENV));

    // Subsequent auto-sync for the manual MacBook is a no-op.
    const repeat = syncAutoMacAgentEntry(
      syncedMacBook.record,
      {
        baseUrl: MACBOOK_MANUAL.baseUrl,
        token: "another-auto-token-0123456789abcdef",
        environmentId: MACBOOK_ENV,
        source: "auto",
      },
      "hash-mb-auto-2",
    );
    expect(repeat.changed).toBe(false);
  });

  it("ignores auto-sync for dismissed token hashes", () => {
    const record: StoredMacAgentRecord = {
      entries: [MACBOOK_MANUAL],
      selectedKey: macCredentialKey(MACBOOK_MANUAL),
      dismissedTokenHashes: ["hash-studio"],
    };
    const res = syncAutoMacAgentEntry(record, STUDIO_AUTO, "hash-studio");
    expect(res.changed).toBe(false);
    expect(res.record.entries).toEqual([MACBOOK_MANUAL]);
  });

  it("manual save selects the newly saved Mac and preserves existing Macs", () => {
    const start: StoredMacAgentRecord = {
      entries: [STUDIO_AUTO],
      selectedKey: macEnvironmentKey(STUDIO_ENV),
      dismissedTokenHashes: ["hash-mb"],
    };
    const next = upsertManualMacAgentEntry(start, MACBOOK_MANUAL, "hash-mb");
    expect(next.changed).toBe(true);
    expect(next.record.entries).toEqual([STUDIO_AUTO, MACBOOK_MANUAL]);
    expect(next.record.selectedKey).toBe(macManualUrlKey(MACBOOK_MANUAL.baseUrl));
    expect(next.record.dismissedTokenHashes).toEqual([]);
  });

  it("dedupes manual and auto entries keeping manual precedence", () => {
    const deduped = dedupeMacAgentEntries([
      MACBOOK_MANUAL,
      {
        ...MACBOOK_MANUAL,
        token: "auto-token-0123456789abcdef01234567",
        environmentId: MACBOOK_ENV,
        source: "auto",
      },
    ]);
    expect(deduped).toEqual([{ ...MACBOOK_MANUAL, environmentId: MACBOOK_ENV }]);
  });

  it("scopes forget to only the chosen Mac and updates selectedKey cleanly", () => {
    const start: StoredMacAgentRecord = {
      entries: [MACBOOK_MANUAL, STUDIO_AUTO],
      selectedKey: macManualUrlKey(MACBOOK_MANUAL.baseUrl),
      dismissedTokenHashes: [],
    };
    const afterForgetMacBook = removeMacAgentEntry(
      start,
      macManualUrlKey(MACBOOK_MANUAL.baseUrl),
      "hash-mb",
    );
    expect(afterForgetMacBook.changed).toBe(true);
    expect(afterForgetMacBook.removed).toEqual(MACBOOK_MANUAL);
    expect(afterForgetMacBook.record.entries).toEqual([STUDIO_AUTO]);
    expect(afterForgetMacBook.record.selectedKey).toBe(macEnvironmentKey(STUDIO_ENV));
    expect(afterForgetMacBook.record.dismissedTokenHashes).toEqual(["hash-mb"]);

    // Forgetting a connected env-bound Mac with keepSelectedKey keeps its env key selected.
    const afterForgetConnectedStudio = removeMacAgentEntry(
      afterForgetMacBook.record,
      macEnvironmentKey(STUDIO_ENV),
      "hash-studio",
      { keepSelectedKey: true },
    );
    expect(afterForgetConnectedStudio.record.entries).toEqual([]);
    expect(afterForgetConnectedStudio.record.selectedKey).toBe(macEnvironmentKey(STUDIO_ENV));
    expect(afterForgetConnectedStudio.record.dismissedTokenHashes).toEqual([
      "hash-mb",
      "hash-studio",
    ]);
  });

  it("builds targets with offline saved agents, connected Darwin servers without agent, no duplicates, and same-host fallback only", () => {
    const targets = buildMacControlTargets({
      savedEntries: [MACBOOK_MANUAL, STUDIO_AUTO],
      connectedEnvironments: [
        // MacBook is offline (Halo closed) -> saved manual entry stays, no Halo fallback.
        {
          environmentId: MACBOOK_ENV,
          label: "MacBook Pro",
          isEnabled: true,
          isConnected: false,
          isDarwin: true,
          routeUrls: ["https://macbook.tail1234.ts.net"],
        },
        // Studio is connected -> binds to Studio target only.
        {
          environmentId: STUDIO_ENV,
          label: "Mac Studio",
          isEnabled: true,
          isConnected: true,
          isDarwin: true,
          routeUrls: ["https://studio.tail1234.ts.net"],
        },
        // Connected Darwin server without saved agent -> included as its own target.
        {
          environmentId: EnvironmentId.make("env-mini"),
          label: "Mac mini",
          isEnabled: true,
          isConnected: true,
          isDarwin: true,
          routeUrls: ["https://mini.tail1234.ts.net"],
        },
        // Connected Linux server without agent -> excluded from Mac targets.
        {
          environmentId: LINUX_ENV,
          label: "Ubuntu VPS",
          isEnabled: true,
          isConnected: true,
          isDarwin: false,
          routeUrls: ["https://vps.tail1234.ts.net"],
        },
      ],
    });

    expect(targets.map((t) => t.key)).toEqual([
      macManualUrlKey(MACBOOK_MANUAL.baseUrl),
      macEnvironmentKey(STUDIO_ENV),
      "env:env-mini",
    ]);
    // Offline manual MacBook never borrows Studio's connectedEnvironmentId.
    expect(targets[0]!.connectedEnvironmentId).toBeNull();
    expect(targets[0]!.environmentId).toBe(MACBOOK_ENV);
    expect(targets[0]!.credentials).toEqual(MACBOOK_MANUAL);
    // Studio has its own connectedEnvironmentId.
    expect(targets[1]!.connectedEnvironmentId).toBe(STUDIO_ENV);
    // Connected Darwin server without saved agent appears with credentials: null.
    expect(targets[2]!.credentials).toBeNull();
    expect(targets[2]!.connectedEnvironmentId).toBe("env-mini");
    // No token leaks into display labels.
    for (const target of targets) {
      expect(target.label).not.toContain(MACBOOK_MANUAL.token);
      expect(target.label).not.toContain(STUDIO_AUTO.token);
    }
  });

  it("merges an unbound manual Mac with a connected Darwin server sharing its Tailscale hostname", () => {
    const targets = buildMacControlTargets({
      savedEntries: [MACBOOK_MANUAL],
      connectedEnvironments: [
        {
          environmentId: MACBOOK_ENV,
          label: "MacBook Pro",
          isEnabled: true,
          isConnected: true,
          isDarwin: true,
          routeUrls: ["http://192.168.1.20:3773", "https://macbook.tail1234.ts.net"],
        },
      ],
    });

    expect(targets).toHaveLength(1);
    expect(targets[0]!.key).toBe(macManualUrlKey(MACBOOK_MANUAL.baseUrl));
    expect(targets[0]!.connectedEnvironmentId).toBe(MACBOOK_ENV);
    expect(targets[0]!.credentials).toEqual(MACBOOK_MANUAL);
  });

  it("disambiguates duplicate labels without exposing tokens", () => {
    const targets = buildMacControlTargets({
      savedEntries: [
        { ...MACBOOK_MANUAL, label: "Work Mac" },
        { ...STUDIO_AUTO, label: "Work Mac" },
      ],
      connectedEnvironments: [],
    });
    expect(targets.map((t) => t.label)).toEqual(["Work Mac (macbook)", "Work Mac (studio)"]);
  });

  it("resolves selected target cleanly across key lookup and fallbacks", () => {
    const targets = buildMacControlTargets({
      savedEntries: [MACBOOK_MANUAL, STUDIO_AUTO],
      connectedEnvironments: [],
    });
    expect(resolveSelectedMacTarget(targets, macEnvironmentKey(STUDIO_ENV))?.key).toBe(
      macEnvironmentKey(STUDIO_ENV),
    );
    expect(resolveSelectedMacTarget(targets, "env:missing")?.key).toBe(
      macManualUrlKey(MACBOOK_MANUAL.baseUrl),
    );
    expect(resolveSelectedMacTarget([], null)).toBeNull();
  });

  describe("resolveMacAgentCredentialsForEnvironment", () => {
    it("resolves each bound Mac to its exact environment and never targets the wrong Mac", () => {
      const entries: SavedMacAgentCredentials[] = [
        { ...MACBOOK_MANUAL, environmentId: MACBOOK_ENV },
        STUDIO_AUTO,
      ];
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries,
          environmentId: MACBOOK_ENV,
          knownEnvironmentCount: 2,
        })?.baseUrl,
      ).toBe(MACBOOK_MANUAL.baseUrl);
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries,
          environmentId: STUDIO_ENV,
          knownEnvironmentCount: 2,
        })?.baseUrl,
      ).toBe(STUDIO_AUTO.baseUrl);
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries,
          environmentId: LINUX_ENV,
          knownEnvironmentCount: 3,
        }),
      ).toBeNull();
    });

    it("resolves an unbound manual Mac only when its Tailscale hostname matches uniquely", () => {
      const entries = [MACBOOK_MANUAL, STUDIO_AUTO];
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries,
          environmentId: MACBOOK_ENV,
          environmentUrls: ["http://192.168.1.5:3773", "https://macbook.tail1234.ts.net"],
          knownEnvironmentCount: 2,
        }),
      ).toEqual(MACBOOK_MANUAL);

      // Without matching Tailscale URL, refuses to guess the unbound manual credential.
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries,
          environmentId: MACBOOK_ENV,
          environmentUrls: ["http://192.168.1.5:3773"],
          knownEnvironmentCount: 2,
        }),
      ).toBeNull();
    });

    it("refuses ambiguous unbound credentials when multiple environments exist", () => {
      // Only MacBook is paired (unbound manual), but phone has BOTH MacBook and Studio configured.
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries: [MACBOOK_MANUAL],
          environmentId: STUDIO_ENV,
          environmentUrls: ["https://studio.tail1234.ts.net"],
          knownEnvironmentCount: 2,
        }),
      ).toBeNull();

      // Even on LAN with no Tailscale route, 2 environments + 1 unbound manual is ambiguous.
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries: [MACBOOK_MANUAL],
          environmentId: STUDIO_ENV,
          environmentUrls: ["http://192.168.1.99:3773"],
          knownEnvironmentCount: 2,
        }),
      ).toBeNull();

      // Single environment with matching Tailscale contradiction is also rejected.
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries: [MACBOOK_MANUAL],
          environmentId: STUDIO_ENV,
          environmentUrls: ["https://studio.tail1234.ts.net"],
          knownEnvironmentCount: 1,
        }),
      ).toBeNull();

      // A sole LAN connection does not prove which Mac owns the manual pairing.
      expect(
        resolveMacAgentCredentialsForEnvironment({
          entries: [MACBOOK_MANUAL],
          environmentId: MACBOOK_ENV,
          environmentUrls: ["http://192.168.1.5:3773"],
          knownEnvironmentCount: 1,
        }),
      ).toBeNull();
    });
  });

  describe("syncDiscoveredMacAgents", () => {
    it("syncs all authorized connected Macs with explicit URLs, skips unauthorized or missing-URL configs, and preserves manual MacBook", async () => {
      let record: StoredMacAgentRecord = {
        entries: [MACBOOK_MANUAL],
        selectedKey: macManualUrlKey(MACBOOK_MANUAL.baseUrl),
        dismissedTokenHashes: [],
      };
      const unauthorizedEnv = EnvironmentId.make("env-unauth");
      const missingUrlEnv = EnvironmentId.make("env-no-url");
      const fetchConfig = vi.fn(async (envId: EnvironmentId) => {
        if (envId === MACBOOK_ENV) {
          return {
            installed: true,
            baseUrl: MACBOOK_MANUAL.baseUrl,
            token: "auto-token-should-not-replace-manual",
            label: "MacBook Server",
          };
        }
        if (envId === STUDIO_ENV) {
          return {
            installed: true,
            baseUrl: STUDIO_AUTO.baseUrl,
            token: STUDIO_AUTO.token,
            label: STUDIO_AUTO.label,
          };
        }
        if (envId === missingUrlEnv) {
          return {
            installed: true,
            token: "token-without-explicit-url-0123456789",
            label: "No URL",
          };
        }
        return null;
      });

      await syncDiscoveredMacAgents({
        environmentIds: [MACBOOK_ENV, STUDIO_ENV, unauthorizedEnv, missingUrlEnv],
        canMaintain: (envId) => envId !== unauthorizedEnv,
        fetchConfig,
        syncCredentials: async (creds) => {
          const next = syncAutoMacAgentEntry(record, creds, `hash:${creds.token}`);
          record = next.record;
          return next.changed;
        },
      });

      expect(fetchConfig).not.toHaveBeenCalledWith(unauthorizedEnv);
      expect(record.entries).toEqual([
        { ...MACBOOK_MANUAL, environmentId: MACBOOK_ENV },
        STUDIO_AUTO,
      ]);
      expect(record.selectedKey).toBe(macEnvironmentKey(MACBOOK_ENV));
    });
  });

  describe("switching guard, same-host fallback, and no-replay actions", () => {
    const sampleStatus = (hostname: string): HaloMacStatus => ({
      hostname,
      sampledAt: 1_700_000_000_000,
      uptimeSeconds: 3_600,
      cpuUtilization: 0.25,
      cpuCount: 10,
      totalMemoryBytes: 32,
      availableMemoryBytes: 16,
      usedMemoryBytes: 16,
      memoryPressure: "normal",
      diskFreeBytes: 100,
      diskTotalBytes: 500,
      apps: [{ id: "halo", name: "Halo", installed: true, running: true }],
    });

    it("aborts in-flight polls and invalidates late polls and late actions on target switch", async () => {
      const guard = createMacSelectionGuard();
      const firstPoll = guard.beginPoll();
      const actionEpoch = guard.currentEpoch();
      const latePollDeferred = Promise.withResolvers<HaloMacStatus>();

      const readingPromise = readMacTargetStatus({
        credentials: MACBOOK_MANUAL,
        connectedEnvironmentId: null,
        signal: firstPoll.signal,
        fetchAgentStatus: () => latePollDeferred.promise,
        fetchHaloServerStatus: vi.fn(async () => sampleStatus("Studio")),
      });

      // Switch to Studio before MacBook's poll or action settles.
      guard.invalidate();
      expect(firstPoll.signal.aborted).toBe(true);
      expect(guard.isCurrent(firstPoll.epoch)).toBe(false);
      expect(guard.isCurrent(actionEpoch)).toBe(false);

      latePollDeferred.resolve(sampleStatus("MacBook"));
      expect(await readingPromise).toEqual({ kind: "aborted" });
    });

    it("falls back only to the exact bound connected environment and keeps offline saved agents offline", async () => {
      const fetchHaloServerStatus = vi.fn(async (envId: EnvironmentId) =>
        sampleStatus(`server-${envId}`),
      );
      const agentFailure = new Error("tailscale unreachable");

      // Offline saved MacBook (connectedEnvironmentId: null) stays offline without touching Studio.
      const offlineReading = await readMacTargetStatus({
        credentials: MACBOOK_MANUAL,
        connectedEnvironmentId: null,
        fetchAgentStatus: async () => {
          throw agentFailure;
        },
        fetchHaloServerStatus,
      });
      expect(offlineReading).toEqual({
        kind: "result",
        status: null,
        source: "offline",
        agentError: agentFailure,
      });
      expect(fetchHaloServerStatus).not.toHaveBeenCalled();

      // Same-host connected Studio falls back to Studio's Halo server.
      const fallbackReading = await readMacTargetStatus({
        credentials: STUDIO_AUTO,
        connectedEnvironmentId: STUDIO_ENV,
        fetchAgentStatus: async () => {
          throw agentFailure;
        },
        fetchHaloServerStatus,
      });
      expect(fallbackReading).toEqual({
        kind: "result",
        status: sampleStatus(`server-${STUDIO_ENV}`),
        source: "halo-server",
        agentError: agentFailure,
      });
      expect(fetchHaloServerStatus).toHaveBeenCalledTimes(1);
      expect(fetchHaloServerStatus).toHaveBeenCalledWith(STUDIO_ENV);

      // Connected Darwin server without saved agent reads directly from its Halo server.
      const darwinOnlyReading = await readMacTargetStatus({
        credentials: null,
        connectedEnvironmentId: STUDIO_ENV,
        fetchAgentStatus: vi.fn(),
        fetchHaloServerStatus,
      });
      expect(darwinOnlyReading).toEqual({
        kind: "result",
        status: sampleStatus(`server-${STUDIO_ENV}`),
        source: "halo-server",
        agentError: null,
      });
    });

    it("never replays a failed Tailscale app action against Halo server RPC", async () => {
      const runHaloServerAction = vi.fn();
      const networkError = new Error("timeout");
      const outcome = await runMacTargetAppAction({
        credentials: STUDIO_AUTO,
        connectedEnvironmentId: STUDIO_ENV,
        appId: "halo",
        action: "open",
        runAgentAction: async () => {
          throw networkError;
        },
        runHaloServerAction,
      });
      expect(outcome).toEqual({ completed: false, reason: "agent-error", error: networkError });
      expect(runHaloServerAction).not.toHaveBeenCalled();
    });

    it("scopes Halo reconnect retries to the target environment and avoids spraying multiple environments", () => {
      expect(
        macTargetReconnectEnvironmentIds({
          targetEnvironmentId: STUDIO_ENV,
        }),
      ).toEqual([STUDIO_ENV]);
      expect(macTargetReconnectEnvironmentIds({ targetEnvironmentId: null })).toEqual([]);
    });
  });
  it("edits a URL in place without stealing another pairing or losing the bound environment", () => {
    const record = { ...emptyRecord(), entries: [MACBOOK_MANUAL, STUDIO_AUTO] };
    for (const entry of record.entries) {
      const replaceKey = macCredentialKey(entry);
      const next = { ...MACBOOK_MANUAL, baseUrl: "https://new.tail1234.ts.net/_halo-mac" };
      const updated = upsertManualMacAgentEntry(record, next, "hash", { replaceKey });
      expect(updated.record.entries).toHaveLength(2);
      expect(updated.entry.environmentId).toBe(entry.environmentId);
      expect(updated.record.entries.some((item) => item.baseUrl === entry.baseUrl)).toBe(false);
      expect(updated.record.selectedKey).toBe(macCredentialKey(updated.entry));
    }
    expect(() =>
      upsertManualMacAgentEntry(record, MACBOOK_MANUAL, "hash", {
        replaceKey: macCredentialKey(STUDIO_AUTO),
      }),
    ).toThrow();
  });
});
