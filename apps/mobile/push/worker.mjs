const TOPIC = "com.columbuslabs.halo";
const TEAM_ID = "78PXX669LQ";
const APNS_PRODUCTION_HOST = "https://api.push.apple.com";
const APNS_SANDBOX_HOST = "https://api.sandbox.push.apple.com";
const DEVICE_TOKEN_PATTERN = /^[0-9a-fA-F]{64,200}$/;
const TOPIC_PATTERN = /^com\.columbuslabs\.halo(\.preview|\.dev)?$/;
const MAX_DEVICES = 10;
const LEASE_MS = 60_000;
const TTL_SECONDS = 300;
const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const RECEIPT_CLEANUP_LIMIT = 1_000;
const HEARTBEAT_OFFLINE_MS = 10 * 60_000;
const HEARTBEAT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const HEARTBEAT_CHECK_LIMIT = 20;
const OFFLINE_ALERT_TTL_MS = 60 * 60_000;
const ONLINE_ALERT_TTL_MS = 10 * 60_000;
const STATUS_ALERTS = {
  offline: {
    title: "Halo is offline",
    body: "Your Mac hasn't checked in for 10 minutes. Alerts resume when it's back.",
    ttlMs: OFFLINE_ALERT_TTL_MS,
  },
  online: {
    title: "Halo is back online",
    body: "Your Mac is reachable again.",
    ttlMs: ONLINE_ALERT_TTL_MS,
  },
};
const JWT_CACHE_MS = 45 * 60_000;
const INVALID_TOKEN_REASONS = new Set(["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"]);
const SAFE_APNS_REASONS = new Set([
  "ExpiredProviderToken",
  "InvalidProviderToken",
  "MissingProviderToken",
  "Forbidden",
  "Unregistered",
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "TopicDisallowed",
  "BadTopic",
  "TooManyRequests",
]);
let cachedToken;
let pendingToken;
const MESSAGES = {
  completed: ["Turn complete", "A Halo turn has completed."],
  failed: ["Turn failed", "A Halo turn needs your attention."],
  approval: ["Approval requested", "A Halo turn needs your approval."],
  input: ["Input requested", "A Halo turn needs your input."],
};
const TITLE_PREFIX = { failed: "Failed", approval: "Approval needed", input: "Input needed" };
const TEXT_FIELDS = { title: 200, preview: 400 };
const APPROVAL_REQUEST_KINDS = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
]);
const ACTIONABLE_APPROVAL_REQUEST_KINDS = new Set([
  "command",
  "file-read",
  "file-change",
  "permission",
]);
const APPROVAL_CATEGORY = "HALO_APPROVAL";
const APPROVAL_EVENT_PREFIX = "approval:";

/** Names the thread and quotes the reply or error; events without them keep the generic text. */
function alertText(event) {
  const [genericTitle, genericBody] = MESSAGES[event.kind];
  if (!event.title) return { title: genericTitle, body: event.preview ?? genericBody };
  const prefix = TITLE_PREFIX[event.kind];
  return {
    title: prefix ? `${prefix} · ${event.title}` : event.title,
    body: event.preview ?? (event.kind === "completed" ? "Finished" : genericBody),
  };
}
const encoder = new TextEncoder();
const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const json = (status, body, retryAfter) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(retryAfter === undefined ? {} : { "retry-after": String(retryAfter) }),
    },
  });

const sha256 = (text) => crypto.subtle.digest("SHA-256", encoder.encode(text));

async function authorized(header, token) {
  if (!header || !token) return false;
  const [provided, expected] = await Promise.all([sha256(header), sha256(`Bearer ${token}`)]);
  return crypto.subtle.timingSafeEqual(provided, expected);
}

function retryAfterSeconds(value, now) {
  if (!value) return undefined;
  if (/^\d{1,9}$/.test(value)) return Number(value);
  const date = Date.parse(value);
  if (!Number.isFinite(date) || new Date(date).toUTCString() !== value) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

async function createToken(env, now) {
  if (
    cachedToken &&
    cachedToken.keyId === env.APNS_KEY_ID &&
    cachedToken.privateKey === env.APNS_PRIVATE_KEY &&
    now >= cachedToken.issuedAt &&
    now - cachedToken.issuedAt < JWT_CACHE_MS
  )
    return cachedToken.token;
  const pem = env.APNS_PRIVATE_KEY.replace(/\\n/g, "\n");
  const encoded = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    bytes,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = b64url(encoder.encode(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID })));
  const claims = b64url(
    encoder.encode(JSON.stringify({ iss: TEAM_ID, iat: Math.floor(now / 1000) })),
  );
  const input = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(input),
  );
  const token = `${input}.${b64url(signature)}`;
  cachedToken = { keyId: env.APNS_KEY_ID, privateKey: env.APNS_PRIVATE_KEY, issuedAt: now, token };
  return token;
}

async function signToken(env, now) {
  if (
    cachedToken &&
    cachedToken.keyId === env.APNS_KEY_ID &&
    cachedToken.privateKey === env.APNS_PRIVATE_KEY &&
    now >= cachedToken.issuedAt &&
    now - cachedToken.issuedAt < JWT_CACHE_MS
  )
    return cachedToken.token;
  if (
    pendingToken &&
    pendingToken.keyId === env.APNS_KEY_ID &&
    pendingToken.privateKey === env.APNS_PRIVATE_KEY
  )
    return pendingToken.promise;
  const entry = {
    keyId: env.APNS_KEY_ID,
    privateKey: env.APNS_PRIVATE_KEY,
    promise: createToken(env, now),
  };
  pendingToken = entry;
  try {
    return await entry.promise;
  } finally {
    if (pendingToken === entry) pendingToken = undefined;
  }
}

function isValidDevice(device) {
  if (!device || typeof device !== "object" || Array.isArray(device)) return false;
  if (Object.keys(device).sort().join(",") !== "environment,token,topic") return false;
  if (typeof device.token !== "string" || !DEVICE_TOKEN_PATTERN.test(device.token)) return false;
  if (device.environment !== "sandbox" && device.environment !== "production") return false;
  if (typeof device.topic !== "string" || !TOPIC_PATTERN.test(device.topic)) return false;
  return true;
}

function validateDevices(devices) {
  if (!Array.isArray(devices) || devices.length === 0 || devices.length > MAX_DEVICES) {
    return false;
  }
  const seen = new Set();
  for (const device of devices) {
    if (!isValidDevice(device)) return false;
    const normalized = device.token.toLowerCase();
    if (seen.has(normalized)) return false;
    seen.add(normalized);
  }
  return true;
}

function parseStoredDevices(raw) {
  if (typeof raw !== "string") return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const valid = [];
  const seen = new Set();
  for (const device of parsed) {
    if (!isValidDevice(device)) continue;
    const normalized = device.token.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    valid.push({
      token: device.token,
      environment: device.environment,
      topic: device.topic,
    });
    if (valid.length >= MAX_DEVICES) break;
  }
  return valid;
}

function validateHeartbeat(value, environment) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const hasDevices = Object.hasOwn(value, "devices");
  const hasStopping = Object.hasOwn(value, "stopping");
  const expected = ["environmentId", "sentAt"];
  if (hasDevices) expected.push("devices");
  if (hasStopping) expected.push("stopping");
  expected.sort();
  if (Object.keys(value).sort().join(",") !== expected.join(",")) return false;
  if (value.environmentId !== environment) return false;
  if (!Number.isSafeInteger(value.sentAt) || value.sentAt < 0) return false;
  if (hasDevices && !validateDevices(value.devices)) return false;
  if (hasStopping && value.stopping !== true) return false;
  return true;
}

function validate(value, environment) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const hasTarget = Object.hasOwn(value, "targetThreadId");
  const hasDevices = Object.hasOwn(value, "devices");
  const hasRequestKind = Object.hasOwn(value, "requestKind");
  const keys = Object.keys(value)
    .filter((key) => !Object.hasOwn(TEXT_FIELDS, key))
    .sort()
    .join(",");
  const expected = ["environmentId", "eventId", "kind", "occurredAt", "threadId"];
  if (hasDevices) expected.push("devices");
  if (hasRequestKind) expected.push("requestKind");
  if (hasTarget) expected.push("targetThreadId");
  expected.sort();
  if (keys !== expected.join(",")) return false;
  if (hasDevices && !validateDevices(value.devices)) return false;
  if (
    hasRequestKind &&
    (value.kind !== "approval" ||
      typeof value.requestKind !== "string" ||
      !APPROVAL_REQUEST_KINDS.has(value.requestKind))
  ) {
    return false;
  }
  for (const [key, limit] of Object.entries(TEXT_FIELDS)) {
    if (!Object.hasOwn(value, key)) continue;
    const text = value[key];
    if (typeof text !== "string" || !text.trim() || text.length > limit) return false;
  }
  const ids = [value.environmentId, value.threadId, value.eventId];
  if (hasTarget) ids.push(value.targetThreadId);
  if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 512)) return false;
  if (
    value.environmentId !== environment ||
    !Object.hasOwn(MESSAGES, value.kind) ||
    !Number.isSafeInteger(value.occurredAt) ||
    value.occurredAt < 0
  )
    return false;
  try {
    encodeURIComponent(value.environmentId);
    encodeURIComponent(value.threadId);
    if (hasTarget) encodeURIComponent(value.targetThreadId);
  } catch {
    return false;
  }
  return true;
}

async function hashKey(parts) {
  return b64url(await sha256(JSON.stringify(parts)));
}

function maxRetryAfter(results) {
  let max;
  for (const result of results) {
    if (result.retryAfter !== undefined) {
      max = max === undefined ? result.retryAfter : Math.max(max, result.retryAfter);
    }
  }
  return max;
}

async function sendApns(env, target, payload, { collapseId, expiration }) {
  let outcome = "retry";
  let reason;
  let retryAfter;
  const host = target.environment === "sandbox" ? APNS_SANDBOX_HOST : APNS_PRODUCTION_HOST;
  try {
    const jwt = await signToken(env, Date.now());
    const response = await fetch(`${host}/3/device/${target.token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": target.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(expiration),
        "apns-collapse-id": collapseId,
        "content-type": "application/json",
      },
      body: payload,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      try {
        const value = (await response.json())?.reason;
        if (SAFE_APNS_REASONS.has(value)) reason = value;
      } catch {}
    }
    const expiredProviderToken = response.status === 403 && reason === "ExpiredProviderToken";
    if (expiredProviderToken && cachedToken?.token === jwt) cachedToken = undefined;
    if (response.status === 429 || response.status >= 500)
      retryAfter = retryAfterSeconds(response.headers.get("retry-after"), Date.now());
    outcome = response.ok
      ? "sent"
      : response.status === 429 || response.status >= 500 || expiredProviderToken
        ? "retry"
        : "permanent";
  } catch {
    outcome = "retry";
  }
  return {
    outcome,
    ...(reason ? { reason } : {}),
    ...(retryAfter !== undefined ? { retryAfter } : {}),
  };
}

function statusTargets(env, devices) {
  if (devices.length > 0) {
    return devices.map((device) => ({
      token: device.token,
      environment: device.environment,
      topic: device.topic,
      legacy: false,
    }));
  }
  if (env.HALO_DEVICE_TOKEN && /^[a-fA-F0-9]{64}$/.test(env.HALO_DEVICE_TOKEN)) {
    return [
      { token: env.HALO_DEVICE_TOKEN, environment: "production", topic: TOPIC, legacy: true },
    ];
  }
  return [];
}

const statusKey = (environmentId, token) =>
  hashKey(["halo-status-mute", environmentId, token.toLowerCase()]);

// Match only an existing phone on a configured Mac. The phone sends neither its
// APNs token nor the Mac's ID, and this credential cannot publish notifications.
async function setStatusMute(request, env) {
  const header = request.headers.get("authorization");
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(header ?? "")) return json(401, { error: "unauthorized" });
  for (const id of [env.HALO_ENVIRONMENT_ID, env.SECONDARY_ENVIRONMENT_ID]) {
    if (!id) continue;
    const row = await env.DB.prepare(
      "SELECT devices_json FROM watcher_heartbeats WHERE environment_id = ?",
    )
      .bind(id)
      .first();
    const targets = statusTargets(
      id === env.HALO_ENVIRONMENT_ID ? env : {},
      parseStoredDevices(row?.devices_json),
    );
    for (const { token } of targets) {
      const proof = await hashKey(["halo-status-preference", id, token.toLowerCase()]);
      if (!(await authorized(header, proof))) continue;
      const sql =
        request.method === "PUT"
          ? "INSERT OR IGNORE INTO status_mutes (target_key) VALUES (?)"
          : "DELETE FROM status_mutes WHERE target_key = ?";
      await env.DB.prepare(sql)
        .bind(await statusKey(id, token))
        .run();
      return json(200, { ok: true });
    }
  }
  return json(403, { error: "unregistered" });
}

async function sendStatusAlert(env, environmentId, kind, devices, now) {
  const targets = statusTargets(environmentId === env.HALO_ENVIRONMENT_ID ? env : {}, devices);
  if (targets.length === 0) return { hasRetry: false, invalidTokens: [] };
  const alert = STATUS_ALERTS[kind];
  const payload = JSON.stringify({
    aps: {
      alert: { title: alert.title, body: alert.body },
      sound: "default",
      "thread-id": "halo-status",
    },
    body: {},
  });
  const collapseId = await hashKey(["halo-status", environmentId]);
  const expiration = Math.floor((now + alert.ttlMs) / 1000);
  let hasRetry = false;
  const invalidTokens = [];
  for (const target of targets) {
    const muted = await env.DB.prepare("SELECT 1 FROM status_mutes WHERE target_key = ?")
      .bind(await statusKey(environmentId, target.token))
      .first();
    if (muted) continue;
    const result = await sendApns(env, target, payload, { collapseId, expiration });
    if (result.outcome === "retry") hasRetry = true;
    if (!target.legacy && result.reason && INVALID_TOKEN_REASONS.has(result.reason)) {
      invalidTokens.push(target.token);
    }
  }
  return { hasRetry, invalidTokens };
}

async function deliverToTarget(env, event, target, payload, expiration, now) {
  let key, lease;
  try {
    // Preserve the original receipt identity across navigation-only changes.
    key = target.legacy
      ? await hashKey([event.environmentId, event.threadId, event.eventId])
      : await hashKey([
          event.environmentId,
          event.threadId,
          event.eventId,
          target.token.toLowerCase(),
        ]);
    lease = crypto.randomUUID();
    const claimed =
      await env.DB.prepare(`INSERT INTO notification_events (event_key, status, lease_id, lease_until, updated_at)
        VALUES (?, 'sending', ?, ?, ?)
        ON CONFLICT(event_key) DO UPDATE SET status='sending', lease_id=excluded.lease_id, lease_until=excluded.lease_until, updated_at=excluded.updated_at
        WHERE notification_events.status='sending' AND notification_events.lease_until <= ?
        RETURNING event_key`)
        .bind(key, lease, now + LEASE_MS, now, now)
        .first();
    if (!claimed) {
      const existing = await env.DB.prepare(
        "SELECT status, lease_until FROM notification_events WHERE event_key = ?",
      )
        .bind(key)
        .first();
      if (existing?.status === "sent") return { status: "duplicate" };
      if (existing?.status === "permanent_failure") return { status: "permanent" };
      const retryAfter = Math.max(1, Math.ceil(((existing?.lease_until ?? now) - now) / 1000));
      return { status: "in_progress", retryAfter };
    }
  } catch {
    return { status: "unavailable" };
  }

  if (expiration <= Math.floor(Date.now() / 1000)) {
    try {
      await env.DB.prepare(
        "UPDATE notification_events SET status = 'sent', lease_id = NULL, lease_until = 0, updated_at = ? WHERE event_key = ? AND status = 'sending' AND lease_id = ?",
      )
        .bind(Date.now(), key, lease)
        .run();
      return { status: "stale" };
    } catch {
      return { status: "unavailable" };
    }
  }

  const { outcome, reason, retryAfter } = await sendApns(env, target, payload, {
    collapseId: key,
    expiration,
  });
  try {
    if (outcome === "retry") {
      await env.DB.prepare(
        "UPDATE notification_events SET lease_until = 0, updated_at = ? WHERE event_key = ? AND status = 'sending' AND lease_id = ?",
      )
        .bind(Date.now(), key, lease)
        .run();
      return { status: "retry", retryAfter, reason };
    }
    const dbStatus = outcome === "sent" ? "sent" : "permanent_failure";
    const result = await env.DB.prepare(
      "UPDATE notification_events SET status = ?, lease_id = NULL, lease_until = 0, updated_at = ? WHERE event_key = ? AND status = 'sending' AND lease_id = ?",
    )
      .bind(dbStatus, Date.now(), key, lease)
      .run();
    if (result.meta?.changes !== 1) return { status: "unavailable" };
    return outcome === "sent" ? { status: "sent" } : { status: "permanent", reason };
  } catch {
    return { status: "unavailable" };
  }
}

async function handleHeartbeat(request, env) {
  let heartbeat;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return json(400, { error: "invalid_heartbeat" });
    heartbeat = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_heartbeat" });
  }
  if (!validateHeartbeat(heartbeat, env.HALO_ENVIRONMENT_ID))
    return json(400, { error: "invalid_heartbeat" });

  const now = Date.now();
  let existing;
  try {
    existing = await env.DB.prepare(
      "SELECT offline_notified_at, devices_json FROM watcher_heartbeats WHERE environment_id = ?",
    )
      .bind(heartbeat.environmentId)
      .first();
    if (heartbeat.stopping) {
      if (heartbeat.devices) {
        await env.DB.prepare(
          `INSERT INTO watcher_heartbeats (environment_id, last_seen_at, paused, devices_json)
          VALUES (?, ?, 1, ?)
          ON CONFLICT(environment_id) DO UPDATE SET
            last_seen_at = excluded.last_seen_at,
            paused = 1,
            devices_json = excluded.devices_json`,
        )
          .bind(heartbeat.environmentId, now, JSON.stringify(heartbeat.devices))
          .run();
      } else {
        await env.DB.prepare(
          `INSERT INTO watcher_heartbeats (environment_id, last_seen_at, paused, devices_json)
          VALUES (?, ?, 1, '[]')
          ON CONFLICT(environment_id) DO UPDATE SET
            last_seen_at = excluded.last_seen_at,
            paused = 1`,
        )
          .bind(heartbeat.environmentId, now)
          .run();
      }
      return json(200, { ok: true });
    }

    const devices = heartbeat.devices ?? [];
    await env.DB.prepare(
      `INSERT INTO watcher_heartbeats (environment_id, last_seen_at, paused, devices_json)
      VALUES (?, ?, 0, ?)
      ON CONFLICT(environment_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        paused = 0,
        devices_json = excluded.devices_json`,
    )
      .bind(heartbeat.environmentId, now, JSON.stringify(devices))
      .run();

    let invalidTokens = [];
    if (existing?.offline_notified_at != null) {
      const sent = await sendStatusAlert(env, heartbeat.environmentId, "online", devices, now);
      invalidTokens = sent.invalidTokens;
      if (invalidTokens.length > 0) {
        const drop = new Set(invalidTokens.map((token) => token.toLowerCase()));
        const remaining = devices.filter((device) => !drop.has(device.token.toLowerCase()));
        await env.DB.prepare(
          "UPDATE watcher_heartbeats SET offline_notified_at = NULL, devices_json = ? WHERE environment_id = ?",
        )
          .bind(JSON.stringify(remaining), heartbeat.environmentId)
          .run();
      } else {
        await env.DB.prepare(
          "UPDATE watcher_heartbeats SET offline_notified_at = NULL WHERE environment_id = ?",
        )
          .bind(heartbeat.environmentId)
          .run();
      }
    }
    return json(200, { ok: true, ...(invalidTokens.length > 0 ? { invalidTokens } : {}) });
  } catch {
    return json(503, { error: "unavailable" });
  }
}

export default {
  async scheduled(_controller, env) {
    const now = Date.now();
    await env.DB.prepare(`DELETE FROM notification_events WHERE event_key IN (
      SELECT event_key FROM notification_events
      WHERE updated_at < ? AND lease_until <= ?
      ORDER BY updated_at LIMIT ?
    )`)
      .bind(now - RECEIPT_RETENTION_MS, now, RECEIPT_CLEANUP_LIMIT)
      .run();
    try {
      const stale = await env.DB.prepare(
        `SELECT environment_id, last_seen_at, devices_json FROM watcher_heartbeats
        WHERE paused = 0 AND offline_notified_at IS NULL AND last_seen_at < ? AND last_seen_at > ?
        ORDER BY last_seen_at LIMIT ?`,
      )
        .bind(now - HEARTBEAT_OFFLINE_MS, now - HEARTBEAT_MAX_AGE_MS, HEARTBEAT_CHECK_LIMIT)
        .all();
      for (const row of stale?.results ?? []) {
        const devices = parseStoredDevices(row.devices_json);
        const { hasRetry, invalidTokens } = await sendStatusAlert(
          env,
          row.environment_id,
          "offline",
          devices,
          now,
        );
        if (invalidTokens.length > 0) {
          const drop = new Set(invalidTokens.map((token) => token.toLowerCase()));
          const remaining = devices.filter((device) => !drop.has(device.token.toLowerCase()));
          if (!hasRetry) {
            await env.DB.prepare(
              "UPDATE watcher_heartbeats SET offline_notified_at = ?, devices_json = ? WHERE environment_id = ? AND last_seen_at = ?",
            )
              .bind(now, JSON.stringify(remaining), row.environment_id, row.last_seen_at)
              .run();
          } else {
            await env.DB.prepare(
              "UPDATE watcher_heartbeats SET devices_json = ? WHERE environment_id = ? AND last_seen_at = ?",
            )
              .bind(JSON.stringify(remaining), row.environment_id, row.last_seen_at)
              .run();
          }
        } else if (!hasRetry) {
          await env.DB.prepare(
            "UPDATE watcher_heartbeats SET offline_notified_at = ? WHERE environment_id = ? AND last_seen_at = ?",
          )
            .bind(now, row.environment_id, row.last_seen_at)
            .run();
        }
      }
    } catch {}
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      url.pathname === "/v1/status-mute" &&
      (request.method === "PUT" || request.method === "DELETE")
    ) {
      return setStatusMute(request, env);
    }
    if (url.pathname === "/health" && request.method === "GET") return json(200, { ok: true });
    if (url.pathname !== "/v1/events" && url.pathname !== "/v1/heartbeat")
      return json(404, { error: "not_found" });
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
    const header = request.headers.get("authorization");
    if (!(await authorized(header, env.PUBLISH_TOKEN))) {
      if (!env.SECONDARY_ENVIRONMENT_ID || !(await authorized(header, env.SECONDARY_PUBLISH_TOKEN)))
        return json(401, { error: "unauthorized" });
      // The second watcher must supply its own registered devices, including on recovery.
      env = {
        ...env,
        HALO_ENVIRONMENT_ID: env.SECONDARY_ENVIRONMENT_ID,
        HALO_DEVICE_TOKEN: undefined,
      };
    }
    if (!env.DB || !env.HALO_ENVIRONMENT_ID || !env.APNS_KEY_ID || !env.APNS_PRIVATE_KEY)
      return json(503, { error: "unavailable" });
    if (url.pathname === "/v1/heartbeat") return handleHeartbeat(request, env);
    let event;
    try {
      const raw = await request.text();
      if (raw.length > 8192) return json(400, { error: "invalid_event" });
      event = JSON.parse(raw);
    } catch {
      return json(400, { error: "invalid_event" });
    }
    if (!validate(event, env.HALO_ENVIRONMENT_ID)) return json(400, { error: "invalid_event" });
    if (
      !event.devices &&
      (!env.HALO_DEVICE_TOKEN || !/^[a-fA-F0-9]{64}$/.test(env.HALO_DEVICE_TOKEN))
    )
      return json(503, { error: "unavailable" });
    const now = Date.now();
    if (event.occurredAt > now + TTL_SECONDS * 1000) return json(400, { error: "invalid_event" });
    const expiration = Math.floor((event.occurredAt + TTL_SECONDS * 1000) / 1000);
    if (expiration <= Math.floor(now / 1000)) return json(200, { status: "stale" });
    const { title, body } = alertText(event);
    const targetThreadId = event.targetThreadId ?? event.threadId;
    const approvalRequestId =
      event.kind === "approval" &&
      ACTIONABLE_APPROVAL_REQUEST_KINDS.has(event.requestKind) &&
      event.eventId.startsWith(APPROVAL_EVENT_PREFIX)
        ? event.eventId.slice(APPROVAL_EVENT_PREFIX.length)
        : "";
    const payload = JSON.stringify({
      aps: {
        alert: { title, body },
        sound: "default",
        "thread-id": await hashKey([event.environmentId, targetThreadId]),
        ...(approvalRequestId ? { category: APPROVAL_CATEGORY } : {}),
      },
      body: {
        deepLink: `/threads/${encodeURIComponent(event.environmentId)}/${encodeURIComponent(targetThreadId)}`,
        ...(approvalRequestId
          ? {
              environmentId: event.environmentId,
              threadId: targetThreadId,
              requestId: approvalRequestId,
            }
          : {}),
      },
    });
    if (encoder.encode(payload).length > 4096) return json(400, { error: "invalid_event" });
    const targets = event.devices
      ? event.devices.map((device) => ({
          token: device.token,
          environment: device.environment,
          topic: device.topic,
          legacy: false,
        }))
      : [{ token: env.HALO_DEVICE_TOKEN, environment: "production", topic: TOPIC, legacy: true }];

    const results = [];
    const invalidTokens = [];
    for (const target of targets) {
      const result = await deliverToTarget(env, event, target, payload, expiration, Date.now());
      results.push(result);
      if (!target.legacy && result.reason && INVALID_TOKEN_REASONS.has(result.reason)) {
        invalidTokens.push(target.token);
      }
    }
    const extra = invalidTokens.length > 0 ? { invalidTokens } : {};
    if (results.some((result) => result.status === "unavailable")) {
      return json(503, { error: "unavailable", ...extra });
    }
    const retries = results.filter((result) => result.status === "retry");
    if (retries.length > 0) {
      const reason = retries.find((result) => result.reason)?.reason;
      return json(
        503,
        { error: "delivery_retry", ...(reason ? { reason } : {}), ...extra },
        maxRetryAfter(retries),
      );
    }
    const inProgress = results.filter((result) => result.status === "in_progress");
    if (inProgress.length > 0) {
      return json(409, { error: "in_progress", ...extra }, maxRetryAfter(inProgress));
    }
    if (results.every((result) => result.status === "permanent")) {
      const reason = results.find((result) => result.reason)?.reason;
      return json(422, {
        error: "permanent_failure",
        ...(reason ? { reason } : {}),
        ...extra,
      });
    }
    const status = results.some((result) => result.status === "sent")
      ? "sent"
      : results.some((result) => result.status === "duplicate")
        ? "duplicate"
        : "stale";
    return json(200, { status, ...extra });
  },
};
