import {
  buildMacControlTargets,
  createMacSelectionGuard,
  macEnvironmentKey,
  macManualUrlKey,
  readMacTargetStatus,
  removeMacAgentEntry,
  resolveSelectedMacTarget,
  runMacTargetAppAction,
  selectMacTargetInRecord,
  syncAutoMacAgentEntry,
  syncDiscoveredMacAgents,
  upsertManualMacAgentEntry,
  type SavedMacAgentCredentials,
  type StoredMacAgentRecord,
} from "@t3tools/client-runtime/halo-mac-control";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HaloMacStatus } from "@t3tools/contracts/haloMacAgent.halo";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveOpenHaloOnMacCredentials } from "./openHaloOnMacLogic.halo";

const MACBOOK_ENV = EnvironmentId.make("env-macbook");
const STUDIO_ENV = EnvironmentId.make("env-studio");
const MACBOOK_URL = "https://macbook.tail1234.ts.net/_halo-mac";
const STUDIO_URL = "https://studio.tail1234.ts.net/_halo-mac";
const MACBOOK_TOKEN = "macbook-secret-token-0123456789abcdef";
const STUDIO_TOKEN = "studio-secret-token-fedcba9876543210";

const MACBOOK_MANUAL: SavedMacAgentCredentials = {
  baseUrl: MACBOOK_URL,
  token: MACBOOK_TOKEN,
  label: "MacBook Pro",
  source: "manual",
};

function statusFor(hostname: string): HaloMacStatus {
  return {
    hostname,
    sampledAt: 1_700_000_000_000,
    uptimeSeconds: 1_800,
    cpuUtilization: 0.3,
    cpuCount: 12,
    totalMemoryBytes: 64,
    availableMemoryBytes: 32,
    usedMemoryBytes: 32,
    memoryPressure: "normal",
    diskFreeBytes: 200,
    diskTotalBytes: 1_000,
    apps: [{ id: "halo", name: "Halo", installed: true, running: true }],
  };
}

describe("macControlFlow.halo", () => {
  it("end-to-end: preserves manual MacBook, auto-discovers Studio, switches cleanly without stale responses, and forgets only chosen Mac", async () => {
    let record: StoredMacAgentRecord = {
      entries: [MACBOOK_MANUAL],
      selectedKey: macManualUrlKey(MACBOOK_URL),
      dismissedTokenHashes: [],
    };

    // Auto-sync discovers Studio while preserving manual MacBook.
    await syncDiscoveredMacAgents({
      environmentIds: [STUDIO_ENV],
      canMaintain: () => true,
      fetchConfig: async () => ({
        installed: true,
        baseUrl: STUDIO_URL,
        token: STUDIO_TOKEN,
        label: "Mac Studio",
      }),
      syncCredentials: async (creds) => {
        const res = syncAutoMacAgentEntry(record, creds, `hash:${creds.token}`);
        record = res.record;
        return res.changed;
      },
    });

    const targets = buildMacControlTargets({
      savedEntries: record.entries,
      connectedEnvironments: [
        {
          environmentId: STUDIO_ENV,
          label: "Mac Studio",
          isEnabled: true,
          isConnected: true,
          isDarwin: true,
          routeUrls: ["https://studio.tail1234.ts.net"],
        },
      ],
    });
    expect(targets.map((target) => target.key)).toEqual([
      macManualUrlKey(MACBOOK_URL),
      macEnvironmentKey(STUDIO_ENV),
    ]);
    // Tokens never appear in selector labels.
    expect(targets.map((target) => target.label)).toEqual(["MacBook Pro", "Mac Studio"]);

    // Selected Mac starts on MacBook (offline Halo server, saved manual agent).
    const initialSelected = resolveSelectedMacTarget(targets, record.selectedKey)!;
    expect(initialSelected.key).toBe(macManualUrlKey(MACBOOK_URL));
    expect(initialSelected.connectedEnvironmentId).toBeNull();

    // Start polling MacBook, then switch to Studio before MacBook's poll resolves.
    const guard = createMacSelectionGuard();
    const macbookPoll = guard.beginPoll();
    const macbookDeferred = Promise.withResolvers<HaloMacStatus>();
    const haloFallbackSpy = vi.fn(async () => statusFor("Mac Studio"));

    const macbookPollPromise = readMacTargetStatus({
      credentials: initialSelected.credentials,
      connectedEnvironmentId: initialSelected.connectedEnvironmentId,
      signal: macbookPoll.signal,
      fetchAgentStatus: () => macbookDeferred.promise,
      fetchHaloServerStatus: haloFallbackSpy,
    });

    // Switch to Studio and persist selection.
    record = selectMacTargetInRecord(record, macEnvironmentKey(STUDIO_ENV)).record;
    guard.invalidate();
    macbookDeferred.resolve(statusFor("MacBook Pro"));
    expect(await macbookPollPromise).toEqual({ kind: "aborted" });
    expect(haloFallbackSpy).not.toHaveBeenCalled();

    // Studio polls cleanly and fails over to no replay on action error.
    const studioTarget = resolveSelectedMacTarget(targets, record.selectedKey)!;
    expect(studioTarget.key).toBe(macEnvironmentKey(STUDIO_ENV));
    const runHaloAction = vi.fn();
    const failedAction = await runMacTargetAppAction({
      credentials: studioTarget.credentials,
      connectedEnvironmentId: studioTarget.connectedEnvironmentId,
      appId: "halo",
      action: "open",
      runAgentAction: async () => {
        throw new Error("unreachable");
      },
      runHaloServerAction: runHaloAction,
    });
    expect(failedAction.completed).toBe(false);
    expect(runHaloAction).not.toHaveBeenCalled();

    // Open-on-Mac resolves per environment without targeting the wrong Mac.
    const readyState = { status: "ready" as const, ...record };
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: readyState,
        environmentId: STUDIO_ENV,
        phase: "error",
        environmentUrls: ["https://studio.tail1234.ts.net"],
        knownEnvironmentCount: 2,
      })?.baseUrl,
    ).toBe(STUDIO_URL);
    expect(
      resolveOpenHaloOnMacCredentials({
        credentialsState: readyState,
        environmentId: MACBOOK_ENV,
        phase: "error",
        environmentUrls: ["https://macbook.tail1234.ts.net"],
        knownEnvironmentCount: 2,
      })?.baseUrl,
    ).toBe(MACBOOK_URL);

    // Forget only Studio -> MacBook remains paired and becomes active; Studio cannot auto-resync.
    record = removeMacAgentEntry(
      record,
      macEnvironmentKey(STUDIO_ENV),
      `hash:${STUDIO_TOKEN}`,
    ).record;
    expect(record.entries).toEqual([MACBOOK_MANUAL]);
    expect(record.selectedKey).toBe(macManualUrlKey(MACBOOK_URL));

    // Manual re-save of a new Mac selects it immediately while preserving MacBook.
    const mini: SavedMacAgentCredentials = {
      baseUrl: "https://mini.tail1234.ts.net/_halo-mac",
      token: "mini-secret-token-1122334455667788",
      label: "Mac mini",
      source: "manual",
    };
    record = upsertManualMacAgentEntry(record, mini, "hash:mini").record;
    expect(record.entries).toEqual([MACBOOK_MANUAL, mini]);
    expect(record.selectedKey).toBe(macManualUrlKey(mini.baseUrl));
  });
});
