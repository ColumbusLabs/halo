import * as Schema from "effect/Schema";
import {
  HALO_MAC_APP_IDS,
  type HaloMacAppAction,
  type HaloMacAppActionResult,
  type HaloMacAppId,
  type HaloMacServices,
  type HaloMacStatus,
} from "@t3tools/contracts/haloMacAgent.halo";

import type { SavedMacAgentCredentials } from "./macAgentStorage.halo";

export const DEFAULT_MAC_AGENT_MOUNT_PATH = "/_halo-mac";
const STATUS_TIMEOUT_MS = 4_500;
const ACTION_TIMEOUT_MS = 12_000;

export class MacAgentRequestError extends Schema.TaggedError<
  MacAgentRequestError,
  { readonly brand: unique symbol }
>()("MacAgentRequestError", {
  kind: Schema.Literals(["unauthorized", "network", "http", "invalid"]),
  message: Schema.String,
  statusCode: Schema.optionalKey(Schema.Number),
}) {}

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

export function parseMacAgentPairingInput(
  rawUrlOrJson: string,
  rawToken?: string,
): { readonly baseUrl: string; readonly token: string; readonly label?: string } | null {
  const trimmed = rawUrlOrJson.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const baseUrl =
        typeof parsed.baseUrl === "string" ? normalizeMacAgentBaseUrl(parsed.baseUrl) : null;
      const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
      const label =
        typeof parsed.label === "string" && parsed.label.trim().length > 0
          ? parsed.label.trim()
          : undefined;
      if (!baseUrl || token.length < 16) return null;
      return { baseUrl, token, ...(label ? { label } : {}) };
    } catch {
      return null;
    }
  }
  const baseUrl = normalizeMacAgentBaseUrl(trimmed);
  const token = (rawToken ?? "").trim();
  if (!baseUrl || token.length < 16) return null;
  return { baseUrl, token };
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return isInt(value) && value >= 0;
}

export function parseHaloMacServices(value: unknown): HaloMacServices | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;

  let agentVersion: number | undefined;
  if ("agentVersion" in record && record.agentVersion !== undefined) {
    if (!isNonNegativeInt(record.agentVersion)) {
      return undefined;
    }
    agentVersion = record.agentVersion;
  }

  const rawWatcher = record.pushWatcher;
  if (typeof rawWatcher !== "object" || rawWatcher === null || Array.isArray(rawWatcher)) {
    return undefined;
  }
  const pw = rawWatcher as Record<string, unknown>;
  if (
    typeof pw.installed !== "boolean" ||
    typeof pw.running !== "boolean" ||
    (pw.pid !== null && !isNonNegativeInt(pw.pid)) ||
    (pw.lastExitCode !== null && !isInt(pw.lastExitCode)) ||
    (pw.lastSynchronizedAt !== null && !isNonNegativeInt(pw.lastSynchronizedAt)) ||
    (pw.lastLogLine !== null && typeof pw.lastLogLine !== "string") ||
    (pw.lastLogAt !== null && !isNonNegativeInt(pw.lastLogAt)) ||
    (pw.bundleCommit !== null && typeof pw.bundleCommit !== "string")
  ) {
    return undefined;
  }

  return {
    ...(agentVersion !== undefined ? { agentVersion } : {}),
    pushWatcher: {
      installed: pw.installed,
      running: pw.running,
      pid: pw.pid,
      lastExitCode: pw.lastExitCode,
      lastSynchronizedAt: pw.lastSynchronizedAt,
      lastLogLine: pw.lastLogLine,
      lastLogAt: pw.lastLogAt,
      bundleCommit: pw.bundleCommit,
    },
  };
}

function normalizeStatus(status: HaloMacStatus): HaloMacStatus {
  const services = parseHaloMacServices((status as { readonly services?: unknown }).services);
  if (services !== undefined) {
    return { ...status, services };
  }
  const { services: _ignored, ...rest } = status;
  return rest;
}

function isValidStatus(value: unknown): value is HaloMacStatus {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.hostname !== "string" ||
    typeof record.sampledAt !== "number" ||
    typeof record.uptimeSeconds !== "number" ||
    typeof record.cpuCount !== "number" ||
    typeof record.totalMemoryBytes !== "number" ||
    typeof record.availableMemoryBytes !== "number" ||
    typeof record.usedMemoryBytes !== "number" ||
    !Array.isArray(record.apps)
  ) {
    return false;
  }
  return record.apps.every(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as Record<string, unknown>).id === "string" &&
      (HALO_MAC_APP_IDS as readonly string[]).includes(
        (entry as Record<string, unknown>).id as string,
      ) &&
      typeof (entry as Record<string, unknown>).name === "string" &&
      typeof (entry as Record<string, unknown>).installed === "boolean" &&
      typeof (entry as Record<string, unknown>).running === "boolean",
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    throw new MacAgentRequestError({
      kind: "network",
      message: error instanceof Error ? error.message : "Could not reach Mac agent over Tailscale.",
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function fetchMacAgentStatus(
  credentials: Pick<SavedMacAgentCredentials, "baseUrl" | "token">,
  signal?: AbortSignal,
): Promise<HaloMacStatus> {
  const response = await fetchWithTimeout(
    `${credentials.baseUrl}/v1/status`,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${credentials.token}`,
        accept: "application/json",
      },
    },
    STATUS_TIMEOUT_MS,
    signal,
  );
  if (response.status === 401 || response.status === 403) {
    throw new MacAgentRequestError({
      kind: "unauthorized",
      message: "Mac agent token was rejected.",
      statusCode: response.status,
    });
  }
  if (!response.ok) {
    throw new MacAgentRequestError({
      kind: "http",
      message: `Mac agent returned HTTP ${response.status}.`,
      statusCode: response.status,
    });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new MacAgentRequestError({
      kind: "invalid",
      message: "Mac agent returned invalid JSON.",
    });
  }
  if (!isValidStatus(body)) {
    throw new MacAgentRequestError({
      kind: "invalid",
      message: "Mac agent returned an unexpected status payload.",
    });
  }
  return normalizeStatus(body);
}

export async function runMacAgentAppAction(
  credentials: Pick<SavedMacAgentCredentials, "baseUrl" | "token">,
  appId: HaloMacAppId,
  action: HaloMacAppAction,
): Promise<HaloMacAppActionResult> {
  const response = await fetchWithTimeout(
    `${credentials.baseUrl}/v1/apps/action`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ appId, action }),
    },
    ACTION_TIMEOUT_MS,
  );
  if (response.status === 401 || response.status === 403) {
    throw new MacAgentRequestError({
      kind: "unauthorized",
      message: "Mac agent token was rejected.",
      statusCode: response.status,
    });
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed = await response.json();
    if (typeof parsed === "object" && parsed !== null) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore unparseable body and handle via status check.
  }
  if (!response.ok && typeof body.ok !== "boolean") {
    throw new MacAgentRequestError({
      kind: "http",
      message:
        typeof body.error === "string" ? body.error : `Mac agent returned HTTP ${response.status}.`,
      statusCode: response.status,
    });
  }
  const status = isValidStatus(body.status) ? normalizeStatus(body.status) : undefined;
  return {
    ok: body.ok === true,
    appId,
    action,
    running: body.running === true,
    ...(typeof body.message === "string" ? { message: body.message } : {}),
    ...(status ? { status } : {}),
  };
}

export function formatUptime(uptimeSeconds: number): string {
  const safe = Math.max(0, Math.floor(uptimeSeconds));
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}
