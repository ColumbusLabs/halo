import { IssueTrackerKind, type IssueTrackerConnectionList } from "@t3tools/contracts/issue";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export const HALO_LINEAR_TRACKER = IssueTrackerKind.make("linear");

/** Non-reversible two-lane 32-bit FNV-1a hex fingerprint + length for in-memory dedup keys. */
export function fingerprintLinearToken(token: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${token.length}`;
}

export function isLinearConnectedOnServer(list: IssueTrackerConnectionList): boolean {
  return [...list.trackers, ...(list.accounts ?? [])].some(
    (entry) => entry.tracker === HALO_LINEAR_TRACKER && entry.connected && entry.account !== null,
  );
}

/**
 * Each explicit save must reach every eligible server once, even for the same token.
 */
export function shouldSkipLinearTokenRead(input: {
  readonly mode: "migrate" | "replace";
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly cachedTokenFingerprint: string | null | undefined;
  readonly synced: ReadonlySet<string>;
  readonly replaceEpoch?: number;
  readonly replacedEpochs?: ReadonlyMap<EnvironmentId, number>;
}): boolean {
  if (input.cachedTokenFingerprint === undefined) return false;
  if (input.cachedTokenFingerprint === null) return true;
  if (input.mode === "replace") {
    return (
      input.replaceEpoch !== undefined &&
      input.environmentIds.every((id) => input.replacedEpochs?.get(id) === input.replaceEpoch)
    );
  }
  return input.environmentIds.every((envId) =>
    input.synced.has(`${envId}:${input.cachedTokenFingerprint}`),
  );
}

export interface SyncLinearTokenDeps {
  readonly canWriteSettings: (environmentId: EnvironmentId) => boolean;
  readonly supportsIssues: (environmentId: EnvironmentId) => boolean;
  readonly listConnections: (
    environmentId: EnvironmentId,
  ) => Promise<IssueTrackerConnectionList | null>;
  readonly connectTracker: (
    environmentId: EnvironmentId,
    token: string,
  ) => Promise<{ readonly ok: boolean; readonly alreadyConnectedElsewhere?: boolean }>;
  readonly synced: Set<string>;
  readonly replacedEpochs?: Map<EnvironmentId, number>;
}

export async function syncLinearTokenToEnvironments(
  input: {
    readonly token: string;
    readonly environmentIds: ReadonlyArray<EnvironmentId>;
    readonly mode: "migrate" | "replace";
    readonly replaceEpoch?: number;
    readonly isCancelled?: () => boolean;
  },
  deps: SyncLinearTokenDeps,
): Promise<void> {
  const trimmed = input.token.trim();
  if (trimmed.length === 0) return;

  const fingerprint = fingerprintLinearToken(trimmed);
  for (const environmentId of input.environmentIds) {
    if (input.isCancelled?.()) return;
    if (!deps.canWriteSettings(environmentId) || !deps.supportsIssues(environmentId)) {
      continue;
    }

    const cacheKey = `${environmentId}:${fingerprint}`;
    const shouldReplaceHere =
      input.mode === "replace" &&
      (input.replaceEpoch === undefined ||
        deps.replacedEpochs?.get(environmentId) !== input.replaceEpoch);

    if (!shouldReplaceHere) {
      if (deps.synced.has(cacheKey)) continue;
      const list = await deps.listConnections(environmentId);
      if (input.isCancelled?.()) return;
      if (list === null) continue;
      if (isLinearConnectedOnServer(list)) {
        deps.synced.add(cacheKey);
        continue;
      }
    }

    const result = await deps.connectTracker(environmentId, trimmed);
    if (result.ok || result.alreadyConnectedElsewhere) {
      deps.synced.add(cacheKey);
      if (shouldReplaceHere && input.replaceEpoch !== undefined) {
        deps.replacedEpochs?.set(environmentId, input.replaceEpoch);
      }
    }
  }
}
