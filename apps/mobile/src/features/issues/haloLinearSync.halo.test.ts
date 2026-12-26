import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  IssueTrackerKind,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts/issue";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  fingerprintLinearToken,
  HALO_LINEAR_TRACKER,
  isLinearConnectedOnServer,
  shouldSkipLinearTokenRead,
  syncLinearTokenToEnvironments,
  type SyncLinearTokenDeps,
} from "./haloLinearSyncLogic.halo";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const jiraTracker = IssueTrackerKind.make("jira");

function makeConnection(
  overrides: Partial<IssueTrackerConnection> & {
    readonly tracker: IssueTrackerKind;
    readonly connected: boolean;
    readonly account: string | null;
  },
): IssueTrackerConnection {
  return {
    displayName: overrides.tracker === jiraTracker ? "Jira" : "Linear",
    host: overrides.tracker === jiraTracker ? "jira.example.com" : "linear.app",
    scopeNoun: overrides.tracker === jiraTracker ? "project" : "team",
    credential: {
      label: "Personal API key",
      helpUrl: "https://linear.app/settings/account/security",
    },
    detail: null,
    scopes: [],
    ...overrides,
  };
}

function makeList(
  trackers: ReadonlyArray<IssueTrackerConnection>,
  accounts?: ReadonlyArray<IssueTrackerConnection>,
): IssueTrackerConnectionList {
  return {
    trackers: [...trackers],
    ...(accounts ? { accounts: [...accounts] } : {}),
    bindings: {},
  };
}

function makeDeps(overrides: Partial<SyncLinearTokenDeps> = {}) {
  const listConnections =
    overrides.listConnections ??
    vi.fn<SyncLinearTokenDeps["listConnections"]>(async () => makeList([]));
  const connectTracker =
    overrides.connectTracker ??
    vi.fn<SyncLinearTokenDeps["connectTracker"]>(async () => ({ ok: true }));
  const deps: SyncLinearTokenDeps = {
    canWriteSettings: () => true,
    supportsIssues: () => true,
    ...overrides,
    listConnections,
    connectTracker,
    synced: overrides.synced ?? new Set<string>(),
  };
  return { deps, listConnections, connectTracker };
}

describe("haloLinearSync", () => {
  describe("fingerprintLinearToken", () => {
    it("is deterministic, distinct for different tokens, and never contains the raw token", () => {
      const tokenA = "lin_api_secret_token_alpha_12345";
      const tokenB = "lin_api_secret_token_beta_67890";
      const fpA1 = fingerprintLinearToken(tokenA);
      const fpA2 = fingerprintLinearToken(tokenA);
      const fpB = fingerprintLinearToken(tokenB);

      expect(fpA1).toBe(fpA2);
      expect(fpA1).not.toBe(fpB);
      expect(fpA1).not.toContain(tokenA);
      expect(fpA1).not.toContain("secret_token");
      expect(fpA1).not.toContain("lin_api_");
      expect(fpA1.endsWith(`:${tokenA.length}`)).toBe(true);
    });
  });

  describe("isLinearConnectedOnServer", () => {
    it("returns false when Linear is disconnected or its saved credential was rejected", () => {
      expect(isLinearConnectedOnServer(makeList([]))).toBe(false);
      expect(
        isLinearConnectedOnServer(
          makeList([
            makeConnection({
              tracker: HALO_LINEAR_TRACKER,
              connected: false,
              account: null,
            }),
          ]),
        ),
      ).toBe(false);
      expect(
        isLinearConnectedOnServer(
          makeList([
            makeConnection({
              tracker: HALO_LINEAR_TRACKER,
              connected: true,
              account: null,
              detail: "The saved credential was rejected.",
            }),
          ]),
        ),
      ).toBe(false);
    });

    it("returns true when the first Linear account is connected with a non-null account", () => {
      expect(
        isLinearConnectedOnServer(
          makeList([
            makeConnection({
              tracker: HALO_LINEAR_TRACKER,
              connected: true,
              account: "Zach",
            }),
          ]),
        ),
      ).toBe(true);
    });

    it("returns true when an added Linear account is connected with a non-null account", () => {
      expect(
        isLinearConnectedOnServer(
          makeList(
            [
              makeConnection({
                tracker: HALO_LINEAR_TRACKER,
                connected: false,
                account: null,
              }),
            ],
            [
              makeConnection({
                tracker: HALO_LINEAR_TRACKER,
                connected: true,
                account: "Work",
              }),
            ],
          ),
        ),
      ).toBe(true);
    });

    it("ignores Jira connections", () => {
      expect(
        isLinearConnectedOnServer(
          makeList(
            [makeConnection({ tracker: jiraTracker, connected: true, account: "JiraUser" })],
            [makeConnection({ tracker: jiraTracker, connected: true, account: "JiraWork" })],
          ),
        ),
      ).toBe(false);
    });
  });

  describe("syncLinearTokenToEnvironments", () => {
    it("ignores empty or whitespace-only tokens", async () => {
      const { deps, listConnections, connectTracker } = makeDeps();
      await syncLinearTokenToEnvironments(
        { token: "   ", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      await syncLinearTokenToEnvironments(
        { token: "", environmentIds: [envA], mode: "replace" },
        deps,
      );
      expect(listConnections).not.toHaveBeenCalled();
      expect(connectTracker).not.toHaveBeenCalled();
    });

    it("migrates disconnected servers and caches success so subsequent calls skip them", async () => {
      const { deps, listConnections, connectTracker } = makeDeps();
      await syncLinearTokenToEnvironments(
        { token: "  lin_api_test_1  ", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(listConnections).toHaveBeenCalledTimes(1);
      expect(listConnections).toHaveBeenCalledWith(envA);
      expect(connectTracker).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledWith(envA, "lin_api_test_1");

      await syncLinearTokenToEnvironments(
        { token: "lin_api_test_1", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(listConnections).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledTimes(1);
    });

    it("skips servers that already have Linear connected on first or added account and caches them", async () => {
      const { deps, listConnections, connectTracker } = makeDeps({
        listConnections: vi.fn<SyncLinearTokenDeps["listConnections"]>(async (envId) =>
          envId === envA
            ? makeList([
                makeConnection({
                  tracker: HALO_LINEAR_TRACKER,
                  connected: true,
                  account: "Primary",
                }),
              ])
            : makeList(
                [],
                [
                  makeConnection({
                    tracker: HALO_LINEAR_TRACKER,
                    connected: true,
                    account: "Secondary",
                  }),
                ],
              ),
        ),
      });

      await syncLinearTokenToEnvironments(
        { token: "lin_api_test_2", environmentIds: [envA, envB], mode: "migrate" },
        deps,
      );
      expect(connectTracker).not.toHaveBeenCalled();
      expect(deps.synced.size).toBe(2);

      await syncLinearTokenToEnvironments(
        { token: "lin_api_test_2", environmentIds: [envA, envB], mode: "migrate" },
        deps,
      );
      expect(listConnections).toHaveBeenCalledTimes(2);
    });

    it("reconnects when a server's stored Linear credential was rejected", async () => {
      const { deps, connectTracker } = makeDeps({
        listConnections: vi.fn(async () =>
          makeList([
            makeConnection({
              tracker: HALO_LINEAR_TRACKER,
              connected: true,
              account: null,
              detail: "The saved credential was rejected.",
            }),
          ]),
        ),
      });

      await syncLinearTokenToEnvironments(
        { token: "lin_api_fresh", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(connectTracker).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledWith(envA, "lin_api_fresh");
    });

    it("skips servers lacking settings write scope or issues capability", async () => {
      const { deps, listConnections, connectTracker } = makeDeps({
        canWriteSettings: (envId) => envId !== envA,
        supportsIssues: (envId) => envId !== envB,
      });

      await syncLinearTokenToEnvironments(
        { token: "lin_api_scope", environmentIds: [envA, envB], mode: "migrate" },
        deps,
      );
      expect(listConnections).not.toHaveBeenCalled();
      expect(connectTracker).not.toHaveBeenCalled();
      expect(deps.synced.size).toBe(0);
    });

    it("does not cache transient list or connect failures so later calls retry", async () => {
      const listConnections = vi
        .fn<SyncLinearTokenDeps["listConnections"]>()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(makeList([]))
        .mockResolvedValueOnce(makeList([]));
      const connectTracker = vi
        .fn<SyncLinearTokenDeps["connectTracker"]>()
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: true });
      const { deps } = makeDeps({ listConnections, connectTracker });

      // First attempt: list returns null -> no connect, no cache.
      await syncLinearTokenToEnvironments(
        { token: "lin_api_retry", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(connectTracker).not.toHaveBeenCalled();
      expect(deps.synced.size).toBe(0);

      // Second attempt: connect fails -> no cache.
      await syncLinearTokenToEnvironments(
        { token: "lin_api_retry", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(connectTracker).toHaveBeenCalledTimes(1);
      expect(deps.synced.size).toBe(0);

      // Third attempt: succeeds and caches.
      await syncLinearTokenToEnvironments(
        { token: "lin_api_retry", environmentIds: [envA], mode: "migrate" },
        deps,
      );
      expect(connectTracker).toHaveBeenCalledTimes(2);
      expect(deps.synced.size).toBe(1);
    });

    it("in replace mode calls connectTracker directly without listing and treats duplicate-account as synced", async () => {
      const connectTracker = vi
        .fn<SyncLinearTokenDeps["connectTracker"]>()
        .mockResolvedValueOnce({ ok: false, alreadyConnectedElsewhere: true });
      const { deps, listConnections } = makeDeps({ connectTracker });

      // Pre-seed cache for a previous token.
      deps.synced.add(`${envA}:${fingerprintLinearToken("lin_api_old")}`);

      await syncLinearTokenToEnvironments(
        { token: "lin_api_new", environmentIds: [envA], mode: "replace" },
        deps,
      );
      expect(listConnections).not.toHaveBeenCalled();
      expect(connectTracker).toHaveBeenCalledWith(envA, "lin_api_new");
      expect(deps.synced.has(`${envA}:${fingerprintLinearToken("lin_api_new")}`)).toBe(true);
    });

    it("respects isCancelled mid-loop", async () => {
      let cancelled = false;
      const { deps, listConnections, connectTracker } = makeDeps({
        connectTracker: vi.fn(async () => {
          cancelled = true;
          return { ok: true };
        }),
      });

      await syncLinearTokenToEnvironments(
        {
          token: "lin_api_cancel",
          environmentIds: [envA, envB],
          mode: "migrate",
          isCancelled: () => cancelled,
        },
        deps,
      );
      expect(listConnections).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledWith(envA, "lin_api_cancel");
    });

    it("tracks replaceEpoch per environment so a cancelled replace retries unfinished servers without repeating finished ones", async () => {
      let cancelled = false;
      const replacedEpochs = new Map<EnvironmentId, number>();
      const connectTracker = vi
        .fn<SyncLinearTokenDeps["connectTracker"]>()
        .mockImplementationOnce(async () => {
          cancelled = true;
          return { ok: true };
        })
        .mockResolvedValueOnce({ ok: true });
      const { deps, listConnections } = makeDeps({ connectTracker, replacedEpochs });

      await syncLinearTokenToEnvironments(
        {
          token: "lin_api_rotated",
          environmentIds: [envA, envB],
          mode: "replace",
          replaceEpoch: 1,
          isCancelled: () => cancelled,
        },
        deps,
      );
      expect(connectTracker).toHaveBeenCalledTimes(1);
      expect(connectTracker).toHaveBeenCalledWith(envA, "lin_api_rotated");

      // Re-run after cancellation with both environments still eligible: envA is skipped, envB completes replace.
      await syncLinearTokenToEnvironments(
        {
          token: "lin_api_rotated",
          environmentIds: [envA, envB],
          mode: "replace",
          replaceEpoch: 1,
        },
        deps,
      );
      expect(listConnections).not.toHaveBeenCalled();
      expect(connectTracker).toHaveBeenCalledTimes(2);
      expect(connectTracker).toHaveBeenLastCalledWith(envB, "lin_api_rotated");
    });
  });

  describe("shouldSkipLinearTokenRead", () => {
    it("skips foreground Keychain reads in migrate mode when absent or all environments are synced", () => {
      const fp = fingerprintLinearToken("lin_api_saved");
      const synced = new Set<string>([`${envA}:${fp}`, `${envB}:${fp}`]);

      // Unknown cache (first read after launch): must read Keychain.
      expect(
        shouldSkipLinearTokenRead({
          mode: "migrate",
          environmentIds: [envA],
          cachedTokenFingerprint: undefined,
          synced,
        }),
      ).toBe(false);

      // Confirmed no saved token: skip Keychain read.
      expect(
        shouldSkipLinearTokenRead({
          mode: "migrate",
          environmentIds: [envA],
          cachedTokenFingerprint: null,
          synced,
        }),
      ).toBe(true);

      // All eligible environments already synced for cached fingerprint: skip Keychain read.
      expect(
        shouldSkipLinearTokenRead({
          mode: "migrate",
          environmentIds: [envA, envB],
          cachedTokenFingerprint: fp,
          synced,
        }),
      ).toBe(true);

      // New unsynced environment connected: must read Keychain to sync it.
      const envC = EnvironmentId.make("env-c");
      expect(
        shouldSkipLinearTokenRead({
          mode: "migrate",
          environmentIds: [envA, envC],
          cachedTokenFingerprint: fp,
          synced,
        }),
      ).toBe(false);

      const replace = {
        mode: "replace" as const,
        environmentIds: [envA, envB],
        cachedTokenFingerprint: fp,
        synced,
        replaceEpoch: 2,
        replacedEpochs: new Map([
          [envA, 2],
          [envB, 1],
        ]),
      };
      expect(shouldSkipLinearTokenRead(replace)).toBe(false);
      replace.replacedEpochs.set(envB, 2);
      expect(shouldSkipLinearTokenRead(replace)).toBe(true);
      expect(shouldSkipLinearTokenRead({ ...replace, environmentIds: [envC] })).toBe(false);
      expect(shouldSkipLinearTokenRead({ ...replace, cachedTokenFingerprint: null })).toBe(true);

      // Without a known replacement epoch we cannot assume a saved key was sent.
      expect(
        shouldSkipLinearTokenRead({
          mode: "replace",
          environmentIds: [envA],
          cachedTokenFingerprint: fp,
          synced,
        }),
      ).toBe(false);
    });
  });
});
