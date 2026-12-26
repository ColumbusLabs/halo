import type { EnvironmentConnectionPhase } from "./connection/presentation.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HaloMacAppAction,
  HaloMacAppActionResult,
  HaloMacAppId,
  HaloMacStatus,
} from "@t3tools/contracts/haloMacAgent.halo";

export const DEFAULT_MAC_AGENT_MOUNT_PATH = "/_halo-mac";
export const MAX_DISMISSED_MAC_AGENT_TOKENS = 10;

export type MacAgentPairingSource = "auto" | "manual";

export type MacTargetKey = `env:${string}` | `url:${string}`;

export interface SavedMacAgentCredentials {
  readonly baseUrl: string;
  readonly token: string;
  readonly label?: string;
  readonly environmentId?: string;
  readonly source?: MacAgentPairingSource;
}

export interface StoredMacAgentRecord {
  readonly entries: readonly SavedMacAgentCredentials[];
  readonly selectedKey: MacTargetKey | null;
  readonly dismissedTokenHashes: readonly string[];
}

export type MacAgentCredentialsState =
  | { readonly status: "loading" }
  | ({ readonly status: "ready" } & StoredMacAgentRecord);

export interface ConnectedMacEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isEnabled: boolean;
  readonly isConnected: boolean;
  readonly isDarwin: boolean;
  readonly routeUrls?: readonly string[];
}

export interface MacControlTarget {
  readonly key: MacTargetKey;
  /** Safe display label for selector/header; never contains a bearer token. */
  readonly label: string;
  readonly credentials: SavedMacAgentCredentials | null;
  /** Known Halo environment ID for this Mac, even if currently offline. */
  readonly environmentId: EnvironmentId | null;
  /** Non-null only when this exact Mac's bound Halo environment is enabled and connected. */
  readonly connectedEnvironmentId: EnvironmentId | null;
  readonly routeUrls: readonly string[];
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase();
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1" || clean === "[::1]";
}

export function normalizeMacAgentBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }
  // Require HTTPS so the bearer token is never sent in cleartext (allow loopback only for local tests).
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  ) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/u, "");
  const path = cleanPath === "" ? DEFAULT_MAC_AGENT_MOUNT_PATH : cleanPath;
  return `${parsed.origin}${path}`;
}

export function deriveTailscaleMacAgentUrl(urls: readonly string[]): string | null {
  for (const candidate of urls) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" && parsed.hostname.endsWith(".ts.net")) {
        return `${parsed.origin}${DEFAULT_MAC_AGENT_MOUNT_PATH}`;
      }
    } catch {
      // Ignore malformed route URLs.
    }
  }
  return null;
}

export function extractTailscaleHostname(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();
    if (parsed.protocol === "https:" && hostname.endsWith(".ts.net")) {
      return hostname;
    }
  } catch {
    return null;
  }
  return null;
}

export function isMacTargetKey(value: unknown): value is MacTargetKey {
  if (typeof value !== "string") return false;
  if (value.startsWith("env:") && value.length > 4) return true;
  if (value.startsWith("url:") && value.length > 4) return true;
  return false;
}

export function macEnvironmentKey(environmentId: string): MacTargetKey {
  return `env:${environmentId}`;
}

export function macManualUrlKey(baseUrl: string): MacTargetKey {
  const normalized = normalizeMacAgentBaseUrl(baseUrl) ?? baseUrl.trim().replace(/\/+$/u, "");
  return `url:${normalized}`;
}

export function macCredentialKey(
  credential: Pick<SavedMacAgentCredentials, "environmentId" | "baseUrl">,
): MacTargetKey {
  const envId = credential.environmentId?.trim();
  if (envId) {
    return macEnvironmentKey(envId);
  }
  return macManualUrlKey(credential.baseUrl);
}

export function normalizeSavedMacAgentCredentials(value: unknown): SavedMacAgentCredentials | null {
  if (typeof value !== "object" || value === null) return null;
  const parsed = value as Record<string, unknown>;
  if (typeof parsed.baseUrl !== "string" || typeof parsed.token !== "string") {
    return null;
  }
  const baseUrl = normalizeMacAgentBaseUrl(parsed.baseUrl);
  const token = parsed.token.trim();
  if (!baseUrl || token.length < 16) {
    return null;
  }
  const label =
    typeof parsed.label === "string" && parsed.label.trim().length > 0
      ? parsed.label.trim()
      : undefined;
  const environmentId =
    typeof parsed.environmentId === "string" && parsed.environmentId.trim().length > 0
      ? parsed.environmentId.trim()
      : undefined;
  const source: MacAgentPairingSource | undefined =
    parsed.source === "manual" || parsed.source === "auto" ? parsed.source : undefined;
  return {
    baseUrl,
    token,
    ...(label ? { label } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(source ? { source } : {}),
  };
}

function sameCredentials(a: SavedMacAgentCredentials, b: SavedMacAgentCredentials): boolean {
  return (
    a.baseUrl === b.baseUrl &&
    a.token === b.token &&
    a.label === b.label &&
    a.environmentId === b.environmentId &&
    a.source === b.source
  );
}

export function dedupeMacAgentEntries(
  entries: readonly SavedMacAgentCredentials[],
): readonly SavedMacAgentCredentials[] {
  const result: SavedMacAgentCredentials[] = [];
  for (const raw of entries) {
    const normalized = normalizeSavedMacAgentCredentials(raw);
    if (!normalized) continue;
    const existingIndex = result.findIndex(
      (entry) =>
        (normalized.environmentId !== undefined &&
          entry.environmentId === normalized.environmentId) ||
        entry.baseUrl === normalized.baseUrl,
    );
    if (existingIndex === -1) {
      result.push(normalized);
      continue;
    }
    const existing = result[existingIndex]!;
    // Keep manual entries ahead of auto duplicates while preserving any bound environmentId.
    if (existing.source === "manual" && normalized.source !== "manual") {
      if (!existing.environmentId && normalized.environmentId) {
        result[existingIndex] = {
          ...existing,
          environmentId: normalized.environmentId,
          ...(existing.label ? {} : normalized.label ? { label: normalized.label } : {}),
        };
      }
      continue;
    }
    result[existingIndex] = {
      ...normalized,
      ...(!normalized.environmentId && existing.environmentId
        ? { environmentId: existing.environmentId }
        : {}),
      ...(!normalized.label && existing.label ? { label: existing.label } : {}),
    };
  }
  return result;
}

export function upsertManualMacAgentEntry(
  record: StoredMacAgentRecord,
  incoming: SavedMacAgentCredentials,
  tokenHash: string,
  options?: { readonly select?: boolean },
): {
  readonly record: StoredMacAgentRecord;
  readonly entry: SavedMacAgentCredentials;
  readonly changed: boolean;
} {
  const normalized = normalizeSavedMacAgentCredentials(incoming);
  if (!normalized) {
    throw new Error("Invalid Mac agent credentials.");
  }
  const select = options?.select ?? true;
  const dismissedTokenHashes = record.dismissedTokenHashes.filter((hash) => hash !== tokenHash);
  const dismissedChanged = dismissedTokenHashes.length !== record.dismissedTokenHashes.length;

  const envMatchIndex = normalized.environmentId
    ? record.entries.findIndex((entry) => entry.environmentId === normalized.environmentId)
    : -1;
  const urlMatchIndex = record.entries.findIndex((entry) => entry.baseUrl === normalized.baseUrl);
  const primaryIndex = envMatchIndex !== -1 ? envMatchIndex : urlMatchIndex;
  const primary = primaryIndex !== -1 ? record.entries[primaryIndex]! : undefined;
  const secondaryIndex =
    envMatchIndex !== -1 && urlMatchIndex !== -1 && envMatchIndex !== urlMatchIndex
      ? urlMatchIndex
      : -1;
  const secondary = secondaryIndex !== -1 ? record.entries[secondaryIndex]! : undefined;

  const preservedEnvId =
    normalized.environmentId ??
    (primary && primary.baseUrl === normalized.baseUrl ? primary.environmentId : undefined) ??
    (secondary && secondary.baseUrl === normalized.baseUrl ? secondary.environmentId : undefined);
  const preservedLabel = normalized.label ?? primary?.label ?? secondary?.label;
  const nextEntry: SavedMacAgentCredentials = {
    baseUrl: normalized.baseUrl,
    token: normalized.token,
    ...(preservedLabel ? { label: preservedLabel } : {}),
    ...(preservedEnvId ? { environmentId: preservedEnvId } : {}),
    ...(normalized.source ? { source: normalized.source } : {}),
  };

  let nextEntries: SavedMacAgentCredentials[];
  let entriesChanged = false;
  if (primaryIndex === -1) {
    nextEntries = [...record.entries, nextEntry];
    entriesChanged = true;
  } else {
    nextEntries = [];
    for (let i = 0; i < record.entries.length; i += 1) {
      if (i === secondaryIndex) {
        entriesChanged = true;
        continue;
      }
      if (i === primaryIndex) {
        if (!sameCredentials(record.entries[i]!, nextEntry)) {
          entriesChanged = true;
        }
        nextEntries.push(nextEntry);
      } else {
        nextEntries.push(record.entries[i]!);
      }
    }
  }

  const nextEntryKey = macCredentialKey(nextEntry);
  const oldKeys = new Set<MacTargetKey>();
  if (primary) oldKeys.add(macCredentialKey(primary));
  if (secondary) oldKeys.add(macCredentialKey(secondary));

  let nextSelectedKey = record.selectedKey;
  if (select || nextSelectedKey === null) {
    nextSelectedKey = nextEntryKey;
  } else if (oldKeys.has(nextSelectedKey)) {
    nextSelectedKey = nextEntryKey;
  }

  const changed = entriesChanged || dismissedChanged || nextSelectedKey !== record.selectedKey;
  if (!changed) {
    return { record, entry: primary ?? nextEntry, changed: false };
  }
  return {
    record: {
      entries: nextEntries,
      selectedKey: nextSelectedKey,
      dismissedTokenHashes,
    },
    entry: nextEntry,
    changed: true,
  };
}

export function syncAutoMacAgentEntry(
  record: StoredMacAgentRecord,
  incoming: SavedMacAgentCredentials,
  tokenHash: string,
): { readonly record: StoredMacAgentRecord; readonly changed: boolean } {
  const normalized = normalizeSavedMacAgentCredentials({ ...incoming, source: "auto" });
  if (!normalized || !normalized.environmentId) {
    return { record, changed: false };
  }
  if (record.dismissedTokenHashes.includes(tokenHash)) {
    return { record, changed: false };
  }

  const envMatchIndex = record.entries.findIndex(
    (entry) => entry.environmentId === normalized.environmentId,
  );
  const urlMatchIndex = record.entries.findIndex((entry) => entry.baseUrl === normalized.baseUrl);

  // If a manual entry already owns this environmentId or normalized URL, preserve its manual
  // token/source and avoid duplicates. If it is an unbound manual entry for the exact same
  // baseUrl, attach the environmentId so selector/open-on-Mac stay deduplicated and bound.
  if (envMatchIndex !== -1 && record.entries[envMatchIndex]!.source === "manual") {
    return { record, changed: false };
  }
  if (urlMatchIndex !== -1 && record.entries[urlMatchIndex]!.source === "manual") {
    const manualEntry = record.entries[urlMatchIndex]!;
    if (manualEntry.environmentId || envMatchIndex !== -1) {
      return { record, changed: false };
    }
    const oldKey = macCredentialKey(manualEntry);
    const linkedManual: SavedMacAgentCredentials = {
      ...manualEntry,
      environmentId: normalized.environmentId,
      ...(manualEntry.label ? {} : normalized.label ? { label: normalized.label } : {}),
    };
    const nextEntries = record.entries.map((entry, idx) =>
      idx === urlMatchIndex ? linkedManual : entry,
    );
    const nextKey = macCredentialKey(linkedManual);
    const nextSelectedKey = record.selectedKey === oldKey ? nextKey : record.selectedKey;
    return {
      record: {
        entries: nextEntries,
        selectedKey: nextSelectedKey,
        dismissedTokenHashes: record.dismissedTokenHashes,
      },
      changed: true,
    };
  }

  const targetIndex = envMatchIndex !== -1 ? envMatchIndex : urlMatchIndex;
  const secondaryIndex =
    envMatchIndex !== -1 && urlMatchIndex !== -1 && envMatchIndex !== urlMatchIndex
      ? urlMatchIndex
      : -1;

  if (targetIndex === -1) {
    const nextEntries = [...record.entries, normalized];
    const nextSelectedKey = record.selectedKey ?? macCredentialKey(normalized);
    return {
      record: {
        entries: nextEntries,
        selectedKey: nextSelectedKey,
        dismissedTokenHashes: record.dismissedTokenHashes,
      },
      changed: true,
    };
  }

  const existing = record.entries[targetIndex]!;
  const nextEntry: SavedMacAgentCredentials = {
    baseUrl: normalized.baseUrl,
    token: normalized.token,
    ...(normalized.label
      ? { label: normalized.label }
      : existing.label
        ? { label: existing.label }
        : {}),
    environmentId: normalized.environmentId,
    source: "auto",
  };
  const oldKeys = new Set<MacTargetKey>([macCredentialKey(existing)]);
  if (secondaryIndex !== -1) {
    oldKeys.add(macCredentialKey(record.entries[secondaryIndex]!));
  }

  const nextEntries: SavedMacAgentCredentials[] = [];
  let entriesChanged = false;
  for (let i = 0; i < record.entries.length; i += 1) {
    if (i === secondaryIndex) {
      entriesChanged = true;
      continue;
    }
    if (i === targetIndex) {
      if (!sameCredentials(record.entries[i]!, nextEntry)) {
        entriesChanged = true;
      }
      nextEntries.push(nextEntry);
    } else {
      nextEntries.push(record.entries[i]!);
    }
  }

  const nextKey = macCredentialKey(nextEntry);
  const nextSelectedKey =
    record.selectedKey !== null && oldKeys.has(record.selectedKey)
      ? nextKey
      : (record.selectedKey ?? nextKey);

  if (!entriesChanged && nextSelectedKey === record.selectedKey) {
    return { record, changed: false };
  }
  return {
    record: {
      entries: nextEntries,
      selectedKey: nextSelectedKey,
      dismissedTokenHashes: record.dismissedTokenHashes,
    },
    changed: true,
  };
}

export function selectMacTargetInRecord(
  record: StoredMacAgentRecord,
  selectedKey: MacTargetKey | null,
): { readonly record: StoredMacAgentRecord; readonly changed: boolean } {
  if (record.selectedKey === selectedKey) {
    return { record, changed: false };
  }
  return {
    record: {
      ...record,
      selectedKey,
    },
    changed: true,
  };
}

export function findMacAgentEntryToForget(
  record: StoredMacAgentRecord,
  targetKey?: MacTargetKey,
): SavedMacAgentCredentials | null {
  if (targetKey) {
    return record.entries.find((entry) => macCredentialKey(entry) === targetKey) ?? null;
  }
  if (record.selectedKey) {
    const selected = record.entries.find((entry) => macCredentialKey(entry) === record.selectedKey);
    if (selected) return selected;
  }
  return record.entries.length === 1 ? record.entries[0]! : null;
}

export function removeMacAgentEntry(
  record: StoredMacAgentRecord,
  targetKey: MacTargetKey,
  forgottenTokenHash: string,
  options?: { readonly keepSelectedKey?: boolean; readonly maxDismissedTokens?: number },
): {
  readonly record: StoredMacAgentRecord;
  readonly removed: SavedMacAgentCredentials | null;
  readonly changed: boolean;
} {
  const index = record.entries.findIndex((entry) => macCredentialKey(entry) === targetKey);
  if (index === -1) {
    return { record, removed: null, changed: false };
  }
  const removed = record.entries[index]!;
  const nextEntries = record.entries.filter((_, i) => i !== index);
  const maxDismissed = options?.maxDismissedTokens ?? MAX_DISMISSED_MAC_AGENT_TOKENS;
  const dismissedTokenHashes = [
    ...new Set([...record.dismissedTokenHashes, forgottenTokenHash]),
  ].slice(-maxDismissed);

  let nextSelectedKey = record.selectedKey;
  if (record.selectedKey === targetKey) {
    if (options?.keepSelectedKey && targetKey.startsWith("env:")) {
      nextSelectedKey = targetKey;
    } else {
      const fallback = nextEntries[0];
      nextSelectedKey = fallback ? macCredentialKey(fallback) : null;
    }
  }

  return {
    record: {
      entries: nextEntries,
      selectedKey: nextSelectedKey,
      dismissedTokenHashes,
    },
    removed,
    changed: true,
  };
}

function hostLabelFromUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname;
  } catch {
    return baseUrl;
  }
}

function shortHostFromUrl(baseUrl: string): string {
  const host = hostLabelFromUrl(baseUrl);
  const firstDot = host.indexOf(".");
  return firstDot > 0 ? host.slice(0, firstDot) : host;
}

function disambiguateTargetLabels(
  targets: readonly MacControlTarget[],
): readonly MacControlTarget[] {
  const counts = new Map<string, number>();
  for (const target of targets) {
    counts.set(target.label, (counts.get(target.label) ?? 0) + 1);
  }
  return targets.map((target) => {
    if ((counts.get(target.label) ?? 0) <= 1) return target;
    const suffix = target.credentials
      ? shortHostFromUrl(target.credentials.baseUrl)
      : (target.routeUrls
          .map(extractTailscaleHostname)
          .find((host): host is string => host !== null)
          ?.split(".")[0] ?? target.environmentId);
    if (!suffix || target.label.toLowerCase().includes(suffix.toLowerCase())) {
      return target;
    }
    return {
      ...target,
      label: `${target.label} (${suffix})`,
    };
  });
}

export function buildMacControlTargets(input: {
  readonly savedEntries: readonly SavedMacAgentCredentials[];
  readonly connectedEnvironments: readonly ConnectedMacEnvironmentInput[];
}): readonly MacControlTarget[] {
  const envById = new Map<string, ConnectedMacEnvironmentInput>();
  for (const env of input.connectedEnvironments) {
    envById.set(env.environmentId, env);
  }

  const claimedEnvIds = new Set<string>();
  for (const entry of input.savedEntries) {
    if (entry.environmentId) {
      claimedEnvIds.add(entry.environmentId);
    }
  }

  const targets: MacControlTarget[] = [];
  for (const entry of input.savedEntries) {
    const key = macCredentialKey(entry);
    let matchedEnv: ConnectedMacEnvironmentInput | undefined;
    if (entry.environmentId) {
      matchedEnv = envById.get(entry.environmentId);
    } else {
      const entryHost = extractTailscaleHostname(entry.baseUrl);
      if (entryHost) {
        const hostMatches = input.connectedEnvironments.filter(
          (env) =>
            !claimedEnvIds.has(env.environmentId) &&
            (env.routeUrls ?? []).some((url) => extractTailscaleHostname(url) === entryHost),
        );
        if (hostMatches.length === 1) {
          matchedEnv = hostMatches[0]!;
          claimedEnvIds.add(matchedEnv.environmentId);
        }
      }
    }

    const environmentId =
      (entry.environmentId as EnvironmentId | undefined) ?? matchedEnv?.environmentId ?? null;
    const connectedEnvironmentId =
      matchedEnv && matchedEnv.isEnabled && matchedEnv.isConnected
        ? matchedEnv.environmentId
        : null;
    const label = entry.label ?? matchedEnv?.label ?? shortHostFromUrl(entry.baseUrl);
    targets.push({
      key,
      label,
      credentials: entry,
      environmentId,
      connectedEnvironmentId,
      routeUrls: matchedEnv?.routeUrls ?? [],
    });
  }

  const remainingDarwin = input.connectedEnvironments
    .filter(
      (env) =>
        env.isEnabled && env.isConnected && env.isDarwin && !claimedEnvIds.has(env.environmentId),
    )
    .slice()
    .sort(
      (a, b) => a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId),
    );

  for (const env of remainingDarwin) {
    targets.push({
      key: macEnvironmentKey(env.environmentId),
      label: env.label,
      credentials: null,
      environmentId: env.environmentId,
      connectedEnvironmentId: env.environmentId,
      routeUrls: env.routeUrls ?? [],
    });
  }

  return disambiguateTargetLabels(targets);
}

export function resolveSelectedMacTarget(
  targets: readonly MacControlTarget[],
  selectedKey: MacTargetKey | null,
): MacControlTarget | null {
  if (targets.length === 0) return null;
  if (selectedKey !== null) {
    const exact = targets.find((target) => target.key === selectedKey);
    if (exact) return exact;
    if (selectedKey.startsWith("env:")) {
      const envId = selectedKey.slice(4);
      const byEnv = targets.find((target) => target.environmentId === envId);
      if (byEnv) return byEnv;
    } else if (selectedKey.startsWith("url:")) {
      const baseUrl = selectedKey.slice(4);
      const byUrl = targets.find((target) => target.credentials?.baseUrl === baseUrl);
      if (byUrl) return byUrl;
    }
  }
  return targets[0]!;
}

export function resolveMacAgentCredentialsForEnvironment(input: {
  readonly entries: readonly SavedMacAgentCredentials[];
  readonly environmentId: EnvironmentId | null;
  readonly environmentUrls?: readonly string[];
  readonly knownEnvironmentCount?: number;
}): SavedMacAgentCredentials | null {
  const { entries, environmentId, environmentUrls, knownEnvironmentCount } = input;
  if (entries.length === 0) return null;

  if (environmentId !== null) {
    const bound = entries.find((entry) => entry.environmentId === environmentId);
    if (bound) return bound;

    const envTailscaleHosts = new Set<string>();
    for (const url of environmentUrls ?? []) {
      const host = extractTailscaleHostname(url);
      if (host) envTailscaleHosts.add(host);
    }

    if (envTailscaleHosts.size > 0) {
      const unboundHostMatches = entries.filter((entry) => {
        if (entry.environmentId !== undefined) return false;
        const host = extractTailscaleHostname(entry.baseUrl);
        return host !== null && envTailscaleHosts.has(host);
      });
      if (unboundHostMatches.length === 1) {
        return unboundHostMatches[0]!;
      }
      if (unboundHostMatches.length > 1) {
        return null;
      }
    }

    // Never guess an unbound credential when multiple credentials or multiple environments exist,
    // or when the environment's Tailscale hostname contradicts the credential's Tailscale hostname.
    if (entries.length === 1) {
      const sole = entries[0]!;
      if (sole.environmentId !== undefined) return null;
      if (knownEnvironmentCount !== undefined && knownEnvironmentCount > 1) return null;
      const soleHost = extractTailscaleHostname(sole.baseUrl);
      if (soleHost && envTailscaleHosts.size > 0 && !envTailscaleHosts.has(soleHost)) {
        return null;
      }
      return sole;
    }
    return null;
  }

  // environmentId === null: only unambiguous when a single unbound credential exists and there
  // are not multiple environments competing for it.
  if (entries.length === 1) {
    const sole = entries[0]!;
    if (sole.environmentId !== undefined) return null;
    if (knownEnvironmentCount !== undefined && knownEnvironmentCount > 1) return null;
    return sole;
  }
  return null;
}

export function isOpenHaloOnMacEligiblePhase(phase: EnvironmentConnectionPhase): boolean {
  return phase === "error" || phase === "available" || phase === "reconnecting";
}

export interface DiscoveredMacAgentConfig {
  readonly installed: boolean;
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly label?: string | undefined;
}

export async function syncDiscoveredMacAgents(input: {
  readonly environmentIds: readonly EnvironmentId[];
  readonly canMaintain: (environmentId: EnvironmentId) => boolean;
  readonly fetchConfig: (environmentId: EnvironmentId) => Promise<DiscoveredMacAgentConfig | null>;
  readonly syncCredentials: (credentials: SavedMacAgentCredentials) => Promise<boolean>;
  readonly isCancelled?: () => boolean;
}): Promise<void> {
  const authorizedIds = input.environmentIds.filter((environmentId) =>
    input.canMaintain(environmentId),
  );
  await Promise.all(
    authorizedIds.map(async (environmentId) => {
      if (input.isCancelled?.()) return;
      const config = await input.fetchConfig(environmentId);
      if (input.isCancelled?.() || !config) return;
      // Require the server's explicit Tailscale URL so we never send a token to another host.
      const baseUrl = config.baseUrl ? normalizeMacAgentBaseUrl(config.baseUrl) : null;
      if (!config.installed || !config.token || !baseUrl) return;
      await input
        .syncCredentials({
          baseUrl,
          token: config.token,
          ...(config.label ? { label: config.label } : {}),
          environmentId,
          source: "auto",
        })
        .catch(() => {});
    }),
  );
}

export interface MacSelectionGuard {
  readonly currentEpoch: () => number;
  readonly isCurrent: (epoch: number) => boolean;
  readonly beginPoll: () => { readonly epoch: number; readonly signal: AbortSignal };
  readonly endPoll: (signal: AbortSignal) => void;
  readonly invalidate: () => number;
}

export function createMacSelectionGuard(): MacSelectionGuard {
  let epoch = 0;
  let activeController: AbortController | null = null;
  return {
    currentEpoch: () => epoch,
    isCurrent: (candidate) => candidate === epoch,
    beginPoll: () => {
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      return { epoch, signal: controller.signal };
    },
    endPoll: (signal) => {
      if (activeController?.signal === signal) {
        activeController = null;
      }
    },
    invalidate: () => {
      epoch += 1;
      activeController?.abort();
      activeController = null;
      return epoch;
    },
  };
}

export type MacTargetTransportSource =
  | "tailscale-agent"
  | "halo-server"
  | "offline"
  | "unconfigured";

export type MacTargetStatusReading =
  | { readonly kind: "aborted" }
  | {
      readonly kind: "result";
      readonly status: HaloMacStatus | null;
      readonly source: MacTargetTransportSource;
      readonly agentError: unknown;
    };

/**
 * Reads status for the selected Mac only, falling back only to that exact Mac's connected Halo
 * environment (`connectedEnvironmentId`) and never to another Mac.
 */
export async function readMacTargetStatus(input: {
  readonly credentials: SavedMacAgentCredentials | null;
  readonly connectedEnvironmentId: EnvironmentId | null;
  readonly signal?: AbortSignal;
  readonly fetchAgentStatus: (
    credentials: SavedMacAgentCredentials,
    signal?: AbortSignal,
  ) => Promise<HaloMacStatus>;
  readonly fetchHaloServerStatus: (environmentId: EnvironmentId) => Promise<HaloMacStatus | null>;
}): Promise<MacTargetStatusReading> {
  if (!input.credentials) {
    const status = input.connectedEnvironmentId
      ? await input.fetchHaloServerStatus(input.connectedEnvironmentId)
      : null;
    if (input.signal?.aborted) return { kind: "aborted" };
    return {
      kind: "result",
      status,
      source: status ? "halo-server" : "unconfigured",
      agentError: null,
    };
  }
  try {
    const status = await input.fetchAgentStatus(input.credentials, input.signal);
    if (input.signal?.aborted) return { kind: "aborted" };
    return { kind: "result", status, source: "tailscale-agent", agentError: null };
  } catch (agentError) {
    if (input.signal?.aborted) return { kind: "aborted" };
    const status = input.connectedEnvironmentId
      ? await input.fetchHaloServerStatus(input.connectedEnvironmentId)
      : null;
    if (input.signal?.aborted) return { kind: "aborted" };
    return {
      kind: "result",
      status,
      source: status ? "halo-server" : "offline",
      agentError,
    };
  }
}

export type MacTargetActionOutcome =
  | {
      readonly completed: true;
      readonly response: HaloMacAppActionResult;
      readonly source: "tailscale-agent" | "halo-server";
    }
  | { readonly completed: false; readonly reason: "unconfigured" }
  | { readonly completed: false; readonly reason: "halo-unreachable" }
  | { readonly completed: false; readonly reason: "agent-error"; readonly error: unknown };

/**
 * Runs an app action against the selected Mac. When Tailscale credentials are present, never
 * silently replays a failed or timed-out Tailscale action over Halo RPC.
 */
export async function runMacTargetAppAction(input: {
  readonly credentials: SavedMacAgentCredentials | null;
  readonly connectedEnvironmentId: EnvironmentId | null;
  readonly appId: HaloMacAppId;
  readonly action: HaloMacAppAction;
  readonly runAgentAction: (
    credentials: SavedMacAgentCredentials,
    appId: HaloMacAppId,
    action: HaloMacAppAction,
  ) => Promise<HaloMacAppActionResult>;
  readonly runHaloServerAction: (
    environmentId: EnvironmentId,
    appId: HaloMacAppId,
    action: HaloMacAppAction,
  ) => Promise<HaloMacAppActionResult | null>;
}): Promise<MacTargetActionOutcome> {
  if (input.credentials) {
    try {
      const response = await input.runAgentAction(input.credentials, input.appId, input.action);
      return { completed: true, response, source: "tailscale-agent" };
    } catch (error) {
      return { completed: false, reason: "agent-error", error };
    }
  }
  if (!input.connectedEnvironmentId) {
    return { completed: false, reason: "unconfigured" };
  }
  const response = await input.runHaloServerAction(
    input.connectedEnvironmentId,
    input.appId,
    input.action,
  );
  return response
    ? { completed: true, response, source: "halo-server" }
    : { completed: false, reason: "halo-unreachable" };
}

export function macTargetReconnectEnvironmentIds(input: {
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly knownEnvironmentIds: readonly EnvironmentId[];
}): readonly EnvironmentId[] {
  if (input.targetEnvironmentId) {
    return [input.targetEnvironmentId];
  }
  if (input.knownEnvironmentIds.length === 1) {
    return [input.knownEnvironmentIds[0]!];
  }
  return [];
}
