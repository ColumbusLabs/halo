import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import * as NodeFS from "node:fs";
import { afterEach, beforeEach, test, vi } from "vitest";
import worker from "./worker.mjs";

const assert = NodeAssert;
const fixedNow = 1_800_000_000_000;
if (typeof crypto.subtle.timingSafeEqual !== "function") {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: NodeCrypto.timingSafeEqual });
}
const originalFetch = globalThis.fetch;
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
  "verify",
]);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString("base64")}\n-----END PRIVATE KEY-----`;
function setup() {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  const migrations = new URL("./migrations/", import.meta.url);
  for (const file of NodeFS.readdirSync(migrations).sort()) {
    db.exec(NodeFS.readFileSync(new URL(file, migrations), "utf8"));
  }
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              return db.prepare(sql).get(...args) ?? null;
            },
            async run() {
              const result = db.prepare(sql).run(...args);
              return { meta: { changes: Number(result.changes) } };
            },
            async all() {
              return { results: db.prepare(sql).all(...args) };
            },
          };
        },
      };
    },
  };
  return {
    db,
    env: {
      DB,
      PUBLISH_TOKEN: "secret",
      HALO_ENVIRONMENT_ID: "env/1",
      HALO_DEVICE_TOKEN: "ab".repeat(32),
      APNS_KEY_ID: "keyid",
      APNS_PRIVATE_KEY: pem,
    },
  };
}
const event = {
  environmentId: "env/1",
  threadId: "thread/with spaces",
  eventId: "event:1",
  kind: "completed",
  occurredAt: fixedNow,
};
const req = (value = event, auth = "Bearer secret") =>
  new Request("https://example.test/v1/events", {
    method: "POST",
    headers: { authorization: auth },
    body: JSON.stringify(value),
  });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: fixedNow });
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

test("signs and sends generic navigation payload and deduplicates", async () => {
  const { env } = setup();
  let calls = 0;
  globalThis.fetch = async (url, opts) => {
    calls++;
    assert.equal(url, `https://api.push.apple.com/3/device/${env.HALO_DEVICE_TOKEN}`);
    assert.equal(opts.headers["apns-topic"], "com.columbuslabs.halo");
    assert.equal(opts.headers["apns-push-type"], "alert");
    assert.ok(Number(opts.headers["apns-expiration"]) <= Math.floor(fixedNow / 1000) + 300);
    const [header, claims, signature] = opts.headers.authorization.slice(7).split(".");
    assert.equal(JSON.parse(Buffer.from(header, "base64url")).kid, "keyid");
    assert.equal(JSON.parse(Buffer.from(claims, "base64url")).iss, "78PXX669LQ");
    assert.equal(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pair.publicKey,
        Buffer.from(signature, "base64url"),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
      true,
    );
    const payload = JSON.parse(opts.body);
    assert.equal(payload.body.deepLink, "/threads/env%2F1/thread%2Fwith%20spaces");
    assert.ok(!opts.body.includes(event.eventId));
    assert.equal(
      opts.headers["apns-collapse-id"],
      NodeCrypto.createHash("sha256")
        .update(JSON.stringify([event.environmentId, event.threadId, event.eventId]))
        .digest("base64url"),
    );
    return new Response(null, { status: 200 });
  };
  assert.equal((await worker.fetch(req(), env)).status, 200);
  const duplicate = await worker.fetch(req(), env);
  assert.deepEqual(await duplicate.json(), { status: "duplicate" });
  assert.equal(calls, 1);
});

test("groups distinct event alerts by destination while keeping separate collapse IDs", async () => {
  const { env } = setup();
  const deliveries = [];
  globalThis.fetch = async (_url, opts) => {
    deliveries.push([JSON.parse(opts.body).aps["thread-id"], opts.headers["apns-collapse-id"]]);
    return new Response(null, { status: 200 });
  };
  await worker.fetch(req(), env);
  await worker.fetch(req({ ...event, kind: "approval", eventId: "approval:2" }), env);
  await worker.fetch(req({ ...event, threadId: "other" }), env);
  const [[firstThread, firstId], [secondThread, secondId], [differentThread, differentId]] =
    deliveries;
  assert.match(firstThread, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(firstThread, secondThread);
  assert.notEqual(firstThread, differentThread);
  assert.equal(new Set([firstId, secondId, differentId]).size, 3);
});

test("target thread changes navigation and grouping without changing receipt identity", async () => {
  const { env } = setup();
  const deliveries = [];
  globalThis.fetch = async (_url, opts) => {
    deliveries.push(JSON.parse(opts.body));
    return new Response(null, { status: 200 });
  };
  const legacyReceipt = await worker.fetch(req(), env);
  assert.deepEqual(await legacyReceipt.json(), { status: "sent" });
  const duplicate = await worker.fetch(req({ ...event, targetThreadId: "nested/child" }), env);
  assert.deepEqual(await duplicate.json(), { status: "duplicate" });
  await worker.fetch(
    req({ ...event, kind: "input", eventId: "child-request", targetThreadId: "nested/child" }),
    env,
  );
  await worker.fetch(req({ ...event, threadId: "nested/child", eventId: "child-completion" }), env);
  assert.equal(deliveries.length, 3);
  assert.equal(deliveries[1].body.deepLink, "/threads/env%2F1/nested%2Fchild");
  assert.equal(deliveries[1].aps["thread-id"], deliveries[2].aps["thread-id"]);
  assert.notEqual(deliveries[0].aps["thread-id"], deliveries[1].aps["thread-id"]);
});

test("concurrent delivery is leased; retryable response can be retried", async () => {
  const { env } = setup();
  let release, started;
  const begun = new Promise((r) => {
    started = r;
  });
  globalThis.fetch = async () => {
    started();
    return await new Promise((r) => {
      release = r;
    });
  };
  const first = worker.fetch(req(), env);
  await begun;
  const inProgress = await worker.fetch(req(), env);
  assert.equal(inProgress.status, 409);
  assert.equal(inProgress.headers.get("retry-after"), "60");
  release(new Response(null, { status: 503 }));
  assert.equal((await first).status, 503);
  globalThis.fetch = async () => new Response(null, { status: 200 });
  assert.equal((await worker.fetch(req(), env)).status, 200);
});

test("normalizes APNs retry hints without copying arbitrary header text", async () => {
  const { env } = setup();
  for (const [status, retryAfter, expected] of [
    [429, "17", "17"],
    [503, new Date(fixedNow + 40_000).toUTCString(), "40"],
    [503, "1200", "1200"],
    [503, "malformed", null],
  ]) {
    globalThis.fetch = async () =>
      new Response(null, { status, headers: { "retry-after": retryAfter } });
    const response = await worker.fetch(req(), env);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), expected);
  }
});

test("permanent APNs failures remain non-2xx; lease expiry recovers", async () => {
  const { env, db } = setup();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 410 });
  };
  assert.equal((await worker.fetch(req(), env)).status, 422);
  assert.equal((await worker.fetch(req(), env)).status, 422);
  assert.equal(calls, 1);
  db.exec("UPDATE notification_events SET status='sending', lease_until=0");
  globalThis.fetch = async () => new Response(null, { status: 200 });
  assert.equal((await worker.fetch(req(), env)).status, 200);
});

test("rejects unauthorized, malformed, foreign, and oversized events", async () => {
  const { env } = setup();
  for (const header of ["", "Bearer secre", "Bearer secreU"]) {
    assert.equal((await worker.fetch(req(event, header), env)).status, 401);
  }
  assert.equal((await worker.fetch(req(), { ...env, PUBLISH_TOKEN: undefined })).status, 401);
  for (const value of [
    { ...event, extra: "x" },
    { ...event, kind: "unknown" },
    { ...event, environmentId: "other" },
    { ...event, threadId: "\ud800" },
    { ...event, targetThreadId: "\ud800" },
    { ...event, targetThreadId: null },
    { ...event, targetThreadId: "x".repeat(513) },
    { ...event, occurredAt: 1.5 },
    { ...event, occurredAt: fixedNow + 301_000 },
    { ...event, threadId: "🙂".repeat(257) },
    { ...event, title: "" },
    { ...event, title: 7 },
    { ...event, title: "x".repeat(201) },
    { ...event, preview: "   " },
    { ...event, preview: "x".repeat(401) },
  ]) {
    assert.equal((await worker.fetch(req(value), env)).status, 400);
  }
});

test("old events expire without delivery and APNs expiry derives from event time", async () => {
  const { env } = setup();
  let calls = 0;
  globalThis.fetch = async (_url, opts) => {
    calls++;
    assert.equal(
      opts.headers["apns-expiration"],
      String(Math.floor((event.occurredAt + 300_000) / 1000)),
    );
    return new Response(null, { status: 200 });
  };
  assert.deepEqual(
    await (await worker.fetch(req({ ...event, occurredAt: fixedNow - 301_000 }), env)).json(),
    { status: "stale" },
  );
  assert.equal(calls, 0);
  assert.equal((await worker.fetch(req(), env)).status, 200);
  assert.equal(calls, 1);
});

test("scheduled cleanup batches old receipts and protects fresh receipts and live leases", async () => {
  const { env, db } = setup();
  const retentionBoundary = fixedNow - 7 * 24 * 60 * 60_000;
  const insert = db.prepare(
    "INSERT INTO notification_events (event_key, status, lease_until, updated_at) VALUES (?, ?, ?, ?)",
  );
  for (let i = 0; i < 1001; i++) {
    insert.run(`old:${i}`, "sent", 0, retentionBoundary - 1001 + i);
  }
  insert.run("boundary", "sent", 0, retentionBoundary);
  insert.run("fresh", "permanent_failure", 0, fixedNow - 60_000);
  insert.run("leased", "sending", fixedNow + 30_000, retentionBoundary - 1_500);
  insert.run("expired-lease", "sending", fixedNow - 100, retentionBoundary - 1_499);
  const keys = () =>
    db
      .prepare("SELECT event_key FROM notification_events ORDER BY event_key")
      .all()
      .map((row) => row.event_key);

  await worker.scheduled({}, env);
  assert.deepEqual(keys(), ["boundary", "fresh", "leased", "old:1000", "old:999"]);
  await worker.scheduled({}, env);
  assert.deepEqual(keys(), ["boundary", "fresh", "leased"]);
});

test("reuses provider JWT and handles sanitized APNs token errors", async () => {
  const { env } = setup();
  const tokens = [];
  globalThis.fetch = async (_url, opts) => {
    tokens.push(opts.headers.authorization);
    return new Response(null, { status: 200 });
  };
  await worker.fetch(req({ ...event, eventId: "cache1" }), env);
  await worker.fetch(req({ ...event, eventId: "cache2" }), env);
  assert.equal(tokens[0], tokens[1]);
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ reason: "ExpiredProviderToken" }), { status: 403 });
  const retry = await worker.fetch(req({ ...event, eventId: "expired-token" }), env);
  assert.equal(retry.status, 503);
  assert.equal((await retry.json()).reason, "ExpiredProviderToken");
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 });
  const terminal = await worker.fetch(req({ ...event, eventId: "bad-device" }), env);
  assert.equal(terminal.status, 422);
  assert.equal((await terminal.json()).reason, "Unregistered");
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ reason: "secret-token-injected" }), { status: 403 });
  const unknown = await worker.fetch(req({ ...event, eventId: "bad-reason" }), env);
  assert.deepEqual(await unknown.json(), { error: "permanent_failure" });
});

test("delayed ExpiredProviderToken does not evict a newer cached provider JWT", async () => {
  const { env } = setup();
  let releaseDelayed;
  let delayedStarted;
  const delayedInFlight = new Promise((resolve) => {
    delayedStarted = resolve;
  });
  const tokens = new Map();

  globalThis.fetch = async (_url, opts) => {
    const auth = opts.headers.authorization;
    const collapseId = opts.headers["apns-collapse-id"];
    tokens.set(collapseId, auth);
    if (tokens.size === 1) {
      delayedStarted(auth);
      return await new Promise((resolve) => {
        releaseDelayed = resolve;
      });
    }
    if (tokens.size === 2) {
      return new Response(JSON.stringify({ reason: "ExpiredProviderToken" }), { status: 403 });
    }
    return new Response(null, { status: 200 });
  };

  const delayedRequest = worker.fetch(req({ ...event, eventId: "delayed-old-jwt" }), env);
  const oldJwt = await delayedInFlight;
  const evicting = await worker.fetch(req({ ...event, eventId: "evict-old-jwt" }), env);
  assert.equal(evicting.status, 503);

  vi.setSystemTime(fixedNow + 1_000);
  const refreshed = await worker.fetch(req({ ...event, eventId: "mint-fresh-jwt" }), env);
  assert.equal(refreshed.status, 200);
  const freshJwt = [...tokens.values()][2];
  assert.notEqual(freshJwt, oldJwt);

  releaseDelayed(new Response(JSON.stringify({ reason: "ExpiredProviderToken" }), { status: 403 }));
  assert.equal((await delayedRequest).status, 503);

  vi.setSystemTime(fixedNow + 2_000);
  const reused = await worker.fetch(req({ ...event, eventId: "reuse-fresh-jwt" }), env);
  assert.equal(reused.status, 200);
  const reusedJwt = [...tokens.values()][3];
  assert.equal(reusedJwt, freshJwt);
});

test("names the thread and quotes the reply, keeping generic text for older watchers", async () => {
  const { env } = setup();
  const alerts = [];
  globalThis.fetch = async (_url, opts) => {
    alerts.push(JSON.parse(opts.body).aps.alert);
    return new Response(null, { status: 200 });
  };
  const send = (extra, id) => worker.fetch(req({ ...event, eventId: id, ...extra }), env);
  assert.equal(
    (await send({ title: "Fix the drawer", preview: "I enlarged the rows." }, "e:1")).status,
    200,
  );
  await send({ title: "Fix the drawer" }, "e:2");
  await send({ kind: "failed", title: "Fix the drawer", preview: "Usage limit reached." }, "e:3");
  await send({ kind: "approval", title: "Fix the drawer" }, "e:4");
  await send({}, "e:5");
  assert.deepEqual(alerts, [
    { title: "Fix the drawer", body: "I enlarged the rows." },
    { title: "Fix the drawer", body: "Finished" },
    { title: "Failed · Fix the drawer", body: "Usage limit reached." },
    { title: "Approval needed · Fix the drawer", body: "A Halo turn needs your approval." },
    { title: "Turn complete", body: "A Halo turn has completed." },
  ]);
});

test("delivers to multiple devices, routes sandbox host, and isolates per-device receipts", async () => {
  const { env } = setup();
  const prodToken = "11".repeat(32);
  const sandboxToken = "22".repeat(32);
  const devices = [
    { token: prodToken, environment: "production", topic: "com.columbuslabs.halo" },
    { token: sandboxToken, environment: "sandbox", topic: "com.columbuslabs.halo.dev" },
  ];
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({
      url,
      topic: opts.headers["apns-topic"],
      collapseId: opts.headers["apns-collapse-id"],
    });
    return new Response(null, { status: 200 });
  };

  const response = await worker.fetch(req({ ...event, eventId: "multi-1", devices }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "sent" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `https://api.push.apple.com/3/device/${prodToken}`);
  assert.equal(calls[0].topic, "com.columbuslabs.halo");
  assert.equal(calls[1].url, `https://api.sandbox.push.apple.com/3/device/${sandboxToken}`);
  assert.equal(calls[1].topic, "com.columbuslabs.halo.dev");
  assert.notEqual(calls[0].collapseId, calls[1].collapseId);

  const duplicate = await worker.fetch(req({ ...event, eventId: "multi-1", devices }), env);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { status: "duplicate" });
  assert.equal(calls.length, 2);
});

test("retries only the device that transiently failed while skipping already-sent receipts", async () => {
  const { env } = setup();
  const firstToken = "33".repeat(32);
  const secondToken = "44".repeat(32);
  const devices = [
    { token: firstToken, environment: "production", topic: "com.columbuslabs.halo" },
    { token: secondToken, environment: "production", topic: "com.columbuslabs.halo.preview" },
  ];
  const sentUrls = [];
  let failSecond = true;
  globalThis.fetch = async (url) => {
    sentUrls.push(url);
    if (url.endsWith(secondToken) && failSecond) {
      failSecond = false;
      return new Response(null, { status: 503, headers: { "retry-after": "15" } });
    }
    return new Response(null, { status: 200 });
  };

  const firstAttempt = await worker.fetch(
    req({ ...event, eventId: "partial-retry", devices }),
    env,
  );
  assert.equal(firstAttempt.status, 503);
  assert.equal(firstAttempt.headers.get("retry-after"), "15");
  assert.deepEqual(await firstAttempt.json(), { error: "delivery_retry" });
  assert.deepEqual(sentUrls, [
    `https://api.push.apple.com/3/device/${firstToken}`,
    `https://api.push.apple.com/3/device/${secondToken}`,
  ]);

  const retryAttempt = await worker.fetch(
    req({ ...event, eventId: "partial-retry", devices }),
    env,
  );
  assert.equal(retryAttempt.status, 200);
  assert.deepEqual(await retryAttempt.json(), { status: "sent" });
  assert.deepEqual(sentUrls, [
    `https://api.push.apple.com/3/device/${firstToken}`,
    `https://api.push.apple.com/3/device/${secondToken}`,
    `https://api.push.apple.com/3/device/${secondToken}`,
  ]);
});

test("reports invalidTokens for unregistered or bad non-legacy device tokens", async () => {
  const { env } = setup();
  const goodToken = "55".repeat(32);
  const deadToken = "66".repeat(32);
  const wrongTopicToken = "77".repeat(32);
  globalThis.fetch = async (url) => {
    if (url.endsWith(deadToken)) {
      return new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 });
    }
    if (url.endsWith(wrongTopicToken)) {
      return new Response(JSON.stringify({ reason: "DeviceTokenNotForTopic" }), { status: 400 });
    }
    return new Response(null, { status: 200 });
  };

  const mixed = await worker.fetch(
    req({
      ...event,
      eventId: "mixed-invalid",
      devices: [
        { token: goodToken, environment: "production", topic: "com.columbuslabs.halo" },
        { token: deadToken, environment: "production", topic: "com.columbuslabs.halo" },
      ],
    }),
    env,
  );
  assert.equal(mixed.status, 200);
  assert.deepEqual(await mixed.json(), { status: "sent", invalidTokens: [deadToken] });

  const allPermanent = await worker.fetch(
    req({
      ...event,
      eventId: "all-invalid",
      devices: [
        { token: wrongTopicToken, environment: "production", topic: "com.columbuslabs.halo" },
      ],
    }),
    env,
  );
  assert.equal(allPermanent.status, 422);
  assert.deepEqual(await allPermanent.json(), {
    error: "permanent_failure",
    reason: "DeviceTokenNotForTopic",
    invalidTokens: [wrongTopicToken],
  });

  // Legacy secret target never emits invalidTokens.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ reason: "BadDeviceToken" }), { status: 400 });
  const legacyBad = await worker.fetch(req({ ...event, eventId: "legacy-invalid" }), env);
  assert.equal(legacyBad.status, 422);
  assert.deepEqual(await legacyBad.json(), {
    error: "permanent_failure",
    reason: "BadDeviceToken",
  });
});

test("validates devices array strictly and allows omitting HALO_DEVICE_TOKEN when devices are supplied", async () => {
  const { env } = setup();
  const token = "88".repeat(32);
  const validDevice = { token, environment: "production", topic: "com.columbuslabs.halo" };
  for (const devices of [
    [],
    Array.from({ length: 11 }, (_, i) => ({
      ...validDevice,
      token: i.toString(16).padStart(2, "0").repeat(32),
    })),
    [null],
    [{ ...validDevice, extra: 1 }],
    [{ token, environment: "production" }],
    [{ ...validDevice, token: "not-hex" }],
    [{ ...validDevice, environment: "staging" }],
    [{ ...validDevice, topic: "com.example.other" }],
    [validDevice, { ...validDevice, token: token.toUpperCase() }],
  ]) {
    assert.equal((await worker.fetch(req({ ...event, devices }), env)).status, 400);
  }

  const noSecretEnv = { ...env, HALO_DEVICE_TOKEN: undefined };
  assert.equal((await worker.fetch(req(event), noSecretEnv)).status, 503);

  globalThis.fetch = async () => new Response(null, { status: 200 });
  const ok = await worker.fetch(
    req({ ...event, eventId: "no-secret-devices", devices: [validDevice] }),
    noSecretEnv,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { status: "sent" });
});

const heartbeatReq = (value, auth = "Bearer secret") =>
  new Request("https://example.test/v1/heartbeat", {
    method: "POST",
    headers: { authorization: auth },
    body: typeof value === "string" ? value : JSON.stringify(value),
  });

test("isolates both Macs’ event routes, heartbeat ownership and legacy device fallback", async () => {
  const { env } = setup();
  env.SECONDARY_ENVIRONMENT_ID = "env2";
  env.SECONDARY_PUBLISH_TOKEN = "secondary";
  const auth = "Bearer secondary";
  const secondaryEvent = { ...event, environmentId: "env2" };
  const beat = { environmentId: "env2", sentAt: fixedNow };
  assert.equal((await worker.fetch(heartbeatReq(beat, auth), env)).status, 200);
  assert.equal((await worker.fetch(heartbeatReq(beat), env)).status, 400);
  assert.equal(
    (await worker.fetch(heartbeatReq({ ...beat, environmentId: "env/1" }, auth), env)).status,
    400,
  );
  assert.equal((await worker.fetch(req(secondaryEvent), env)).status, 400);
  assert.equal((await worker.fetch(req(event, auth), env)).status, 400);
  assert.equal((await worker.fetch(req(secondaryEvent, auth), env)).status, 503);
  const device = {
    token: "11".repeat(32),
    environment: "production",
    topic: "com.columbuslabs.halo",
  };
  const sent = [];
  globalThis.fetch = async (url, opts) => {
    sent.push([url, JSON.parse(opts.body).body.deepLink]);
    return new Response(null, { status: 200 });
  };
  assert.equal(
    (await worker.fetch(req({ ...secondaryEvent, devices: [device] }, auth), env)).status,
    200,
  );
  assert.deepEqual(sent, [
    ["https://api.push.apple.com/3/device/" + device.token, "/threads/env2/thread%2Fwith%20spaces"],
  ]);
});

test("heartbeat inserts and updates watcher_heartbeats", async () => {
  const { env, db } = setup();
  const token1 = "11".repeat(32);
  const token2 = "22".repeat(32);
  const device1 = { token: token1, environment: "production", topic: "com.columbuslabs.halo" };
  const device2 = { token: token2, environment: "sandbox", topic: "com.columbuslabs.halo.dev" };

  const first = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: fixedNow, devices: [device1] }),
    env,
  );
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true });
  let row = db.prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?").get("env/1");
  assert.equal(row.last_seen_at, fixedNow);
  assert.equal(row.offline_notified_at, null);
  assert.equal(row.paused, 0);
  assert.deepEqual(JSON.parse(row.devices_json), [device1]);

  vi.setSystemTime(fixedNow + 60_000);
  const second = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: fixedNow + 60_000, devices: [device2] }),
    env,
  );
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true });
  row = db.prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?").get("env/1");
  assert.equal(row.last_seen_at, fixedNow + 60_000);
  assert.equal(row.paused, 0);
  assert.deepEqual(JSON.parse(row.devices_json), [device2]);
});

test("rejects unauthorized, malformed, and invalid heartbeats", async () => {
  const { env } = setup();
  assert.equal(
    (await worker.fetch(heartbeatReq({ environmentId: "env/1", sentAt: fixedNow }, ""), env))
      .status,
    401,
  );
  assert.equal(
    (
      await worker.fetch(
        new Request("https://example.test/v1/heartbeat", {
          method: "GET",
          headers: { authorization: "Bearer secret" },
        }),
        env,
      )
    ).status,
    405,
  );
  for (const body of [
    "not-json",
    "x".repeat(8193),
    {},
    { environmentId: "env/1" },
    { sentAt: fixedNow },
    { environmentId: "other", sentAt: fixedNow },
    { environmentId: "env/1", sentAt: -1 },
    { environmentId: "env/1", sentAt: 1.5 },
    { environmentId: "env/1", sentAt: fixedNow, extra: true },
    { environmentId: "env/1", sentAt: fixedNow, stopping: false },
    { environmentId: "env/1", sentAt: fixedNow, stopping: "yes" },
    { environmentId: "env/1", sentAt: fixedNow, devices: [] },
    {
      environmentId: "env/1",
      sentAt: fixedNow,
      devices: [{ token: "bad", environment: "production", topic: "com.columbuslabs.halo" }],
    },
  ]) {
    const res = await worker.fetch(heartbeatReq(body), env);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "invalid_heartbeat" });
  }
});

test("stopping heartbeat sets paused and preserves stored devices unless supplied", async () => {
  const { env, db } = setup();
  const device = {
    token: "aa".repeat(32),
    environment: "production",
    topic: "com.columbuslabs.halo",
  };
  await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: fixedNow, devices: [device] }),
    env,
  );
  vi.setSystemTime(fixedNow + 30_000);
  const res = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: fixedNow + 30_000, stopping: true }),
    env,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const row = db.prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?").get("env/1");
  assert.equal(row.paused, 1);
  assert.equal(row.last_seen_at, fixedNow + 30_000);
  assert.deepEqual(JSON.parse(row.devices_json), [device]);

  const device2 = {
    token: "bb".repeat(32),
    environment: "sandbox",
    topic: "com.columbuslabs.halo.dev",
  };
  vi.setSystemTime(fixedNow + 45_000);
  await worker.fetch(
    heartbeatReq({
      environmentId: "env/1",
      sentAt: fixedNow + 45_000,
      stopping: true,
      devices: [device2],
    }),
    env,
  );
  const updated = db
    .prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?")
    .get("env/1");
  assert.equal(updated.paused, 1);
  assert.deepEqual(JSON.parse(updated.devices_json), [device2]);
});

test("scheduled sends one offline alert for a stale unpaused row and not again on the next run", async () => {
  const { env, db } = setup();
  const goodToken = "11".repeat(32);
  const deadToken = "22".repeat(32);
  const devices = [
    { token: goodToken, environment: "production", topic: "com.columbuslabs.halo" },
    { token: deadToken, environment: "sandbox", topic: "com.columbuslabs.halo.dev" },
  ];
  await worker.fetch(heartbeatReq({ environmentId: "env/1", sentAt: fixedNow, devices }), env);

  // Within 10 minutes: no alert yet.
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    if (url.endsWith(deadToken)) {
      return new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 });
    }
    return new Response(null, { status: 200 });
  };
  vi.setSystemTime(fixedNow + 10 * 60_000);
  await worker.scheduled({}, env);
  assert.equal(calls.length, 0);

  // Past 10 minutes: sends offline alert once and prunes invalid token from devices_json.
  const staleNow = fixedNow + 10 * 60_000 + 1;
  vi.setSystemTime(staleNow);
  await worker.scheduled({}, env);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `https://api.push.apple.com/3/device/${goodToken}`);
  assert.equal(calls[1].url, `https://api.sandbox.push.apple.com/3/device/${deadToken}`);
  assert.deepEqual(calls[0].body, {
    aps: {
      alert: {
        title: "Halo is offline",
        body: "Your Mac hasn't checked in for 10 minutes. Alerts resume when it's back.",
      },
      sound: "default",
      "thread-id": "halo-status",
    },
    body: {},
  });
  assert.equal(
    calls[0].headers["apns-collapse-id"],
    NodeCrypto.createHash("sha256")
      .update(JSON.stringify(["halo-status", "env/1"]))
      .digest("base64url"),
  );
  assert.equal(
    calls[0].headers["apns-expiration"],
    String(Math.floor((staleNow + 60 * 60_000) / 1000)),
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notification_events").get().c, 0);

  const row = db.prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?").get("env/1");
  assert.equal(row.offline_notified_at, staleNow);
  assert.deepEqual(JSON.parse(row.devices_json), [devices[0]]);

  // Next scheduled run does not send again.
  vi.setSystemTime(staleNow + 5 * 60_000);
  await worker.scheduled({}, env);
  assert.equal(calls.length, 2);
});

test("heartbeat after an offline alert sends the online alert to devices, returns invalidTokens, and clears the flag", async () => {
  const { env, db } = setup();
  const goodToken = "33".repeat(32);
  const badToken = "44".repeat(32);
  const devices = [
    { token: goodToken, environment: "production", topic: "com.columbuslabs.halo" },
    { token: badToken, environment: "production", topic: "com.columbuslabs.halo" },
  ];
  await worker.fetch(heartbeatReq({ environmentId: "env/1", sentAt: fixedNow, devices }), env);
  db.prepare("UPDATE watcher_heartbeats SET offline_notified_at = ? WHERE environment_id = ?").run(
    fixedNow + 600_000,
    "env/1",
  );

  const recoveryNow = fixedNow + 900_000;
  vi.setSystemTime(recoveryNow);
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    if (url.endsWith(badToken)) {
      return new Response(JSON.stringify({ reason: "BadDeviceToken" }), { status: 400 });
    }
    return new Response(null, { status: 200 });
  };

  const res = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: recoveryNow, devices }),
    env,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, invalidTokens: [badToken] });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, {
    aps: {
      alert: {
        title: "Halo is back online",
        body: "Your Mac is reachable again.",
      },
      sound: "default",
      "thread-id": "halo-status",
    },
    body: {},
  });
  assert.equal(
    calls[0].headers["apns-expiration"],
    String(Math.floor((recoveryNow + 10 * 60_000) / 1000)),
  );
  const row = db.prepare("SELECT * FROM watcher_heartbeats WHERE environment_id = ?").get("env/1");
  assert.equal(row.offline_notified_at, null);
  assert.equal(row.paused, 0);

  // Even if APNs delivery fails on recovery, offline_notified_at is still cleared (best effort).
  db.prepare("UPDATE watcher_heartbeats SET offline_notified_at = ? WHERE environment_id = ?").run(
    recoveryNow + 600_000,
    "env/1",
  );
  globalThis.fetch = async () => new Response(null, { status: 503 });
  const failedOnline = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: recoveryNow + 700_000, devices: [devices[0]] }),
    env,
  );
  assert.equal(failedOnline.status, 200);
  assert.deepEqual(await failedOnline.json(), { ok: true });
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env/1").offline_notified_at,
    null,
  );
});

test("scheduled skips paused rows and rows older than 7 days", async () => {
  const { env, db } = setup();
  const staleAt = fixedNow - 15 * 60_000;
  const ancientAt = fixedNow - 7 * 24 * 60 * 60_000 - 1;
  db.prepare(
    "INSERT INTO watcher_heartbeats (environment_id, last_seen_at, paused, devices_json) VALUES (?, ?, ?, ?)",
  ).run("env-paused", staleAt, 1, "[]");
  db.prepare(
    "INSERT INTO watcher_heartbeats (environment_id, last_seen_at, paused, devices_json) VALUES (?, ?, ?, ?)",
  ).run("env-ancient", ancientAt, 0, "[]");

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  };
  await worker.scheduled({}, env);
  assert.equal(calls, 0);
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env-paused").offline_notified_at,
    null,
  );
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env-ancient").offline_notified_at,
    null,
  );
});

test("scheduled leaves offline_notified_at null when APNs returns a retry outcome", async () => {
  const { env, db } = setup();
  const token = "55".repeat(32);
  await worker.fetch(
    heartbeatReq({
      environmentId: "env/1",
      sentAt: fixedNow,
      devices: [{ token, environment: "production", topic: "com.columbuslabs.halo" }],
    }),
    env,
  );
  vi.setSystemTime(fixedNow + 15 * 60_000);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(null, { status: 503 });
  };
  await worker.scheduled({}, env);
  assert.equal(calls, 1);
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env/1").offline_notified_at,
    null,
  );

  // Subsequent run retries and sets offline_notified_at on success.
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  };
  await worker.scheduled({}, env);
  assert.equal(calls, 2);
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env/1").offline_notified_at,
    fixedNow + 15 * 60_000,
  );
});

test("scheduled receipt pruning still succeeds when watcher_heartbeats table is missing", async () => {
  const { env, db } = setup();
  db.exec("DROP TABLE watcher_heartbeats");
  db.prepare(
    "INSERT INTO notification_events (event_key, status, lease_until, updated_at) VALUES (?, ?, ?, ?)",
  ).run("expired-receipt", "sent", 0, fixedNow - 8 * 24 * 60 * 60_000);

  await worker.scheduled({}, env);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notification_events").get().c, 0);
});

test("status alerts fall back to HALO_DEVICE_TOKEN when no devices are stored and skip when absent", async () => {
  const { env, db } = setup();
  await worker.fetch(heartbeatReq({ environmentId: "env/1", sentAt: fixedNow }), env);

  vi.setSystemTime(fixedNow + 15 * 60_000);
  const sentUrls = [];
  globalThis.fetch = async (url) => {
    sentUrls.push(url);
    return new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 });
  };
  await worker.scheduled({}, env);
  assert.deepEqual(sentUrls, [`https://api.push.apple.com/3/device/${env.HALO_DEVICE_TOKEN}`]);
  assert.equal(
    db
      .prepare("SELECT offline_notified_at FROM watcher_heartbeats WHERE environment_id = ?")
      .get("env/1").offline_notified_at,
    fixedNow + 15 * 60_000,
  );

  // Recovery heartbeat with no devices also falls back to HALO_DEVICE_TOKEN and never emits invalidTokens.
  vi.setSystemTime(fixedNow + 20 * 60_000);
  const recovery = await worker.fetch(
    heartbeatReq({ environmentId: "env/1", sentAt: fixedNow + 20 * 60_000 }),
    env,
  );
  assert.equal(recovery.status, 200);
  assert.deepEqual(await recovery.json(), { ok: true });
  assert.equal(sentUrls.length, 2);

  // Without devices or HALO_DEVICE_TOKEN, no APNs call is attempted.
  const noSecretEnv = { ...env, HALO_DEVICE_TOKEN: undefined };
  vi.setSystemTime(fixedNow + 35 * 60_000);
  await worker.scheduled({}, noSecretEnv);
  assert.equal(sentUrls.length, 2);
});

test("attaches HALO_APPROVAL category and request metadata only for actionable approval kinds", async () => {
  const { env } = setup();
  const payloads = [];
  globalThis.fetch = async (_url, opts) => {
    payloads.push(JSON.parse(opts.body));
    return new Response(null, { status: 200 });
  };

  const commandRes = await worker.fetch(
    req({
      ...event,
      kind: "approval",
      requestKind: "command",
      eventId: "approval:req-cmd-1",
      targetThreadId: "child/thread",
    }),
    env,
  );
  assert.equal(commandRes.status, 200);

  const elicitationRes = await worker.fetch(
    req({
      ...event,
      kind: "approval",
      requestKind: "mcp-elicitation",
      eventId: "approval:req-mcp-1",
    }),
    env,
  );
  assert.equal(elicitationRes.status, 200);

  const legacyApprovalRes = await worker.fetch(
    req({
      ...event,
      kind: "approval",
      eventId: "approval:req-legacy-1",
    }),
    env,
  );
  assert.equal(legacyApprovalRes.status, 200);

  const emptyRemainderRes = await worker.fetch(
    req({
      ...event,
      kind: "approval",
      requestKind: "permission",
      eventId: "approval:",
    }),
    env,
  );
  assert.equal(emptyRemainderRes.status, 200);

  assert.equal(payloads.length, 4);
  assert.equal(payloads[0].aps.category, "HALO_APPROVAL");
  assert.deepEqual(payloads[0].body, {
    deepLink: "/threads/env%2F1/child%2Fthread",
    environmentId: "env/1",
    threadId: "child/thread",
    requestId: "req-cmd-1",
  });

  assert.equal(Object.hasOwn(payloads[1].aps, "category"), false);
  assert.deepEqual(payloads[1].body, {
    deepLink: "/threads/env%2F1/thread%2Fwith%20spaces",
  });

  assert.equal(Object.hasOwn(payloads[2].aps, "category"), false);
  assert.deepEqual(payloads[2].body, {
    deepLink: "/threads/env%2F1/thread%2Fwith%20spaces",
  });

  assert.equal(Object.hasOwn(payloads[3].aps, "category"), false);
  assert.deepEqual(payloads[3].body, {
    deepLink: "/threads/env%2F1/thread%2Fwith%20spaces",
  });

  for (const invalid of [
    { ...event, kind: "completed", requestKind: "command" },
    { ...event, kind: "input", requestKind: "command" },
    { ...event, kind: "approval", requestKind: "unknown" },
    { ...event, kind: "approval", requestKind: null },
  ]) {
    assert.equal((await worker.fetch(req(invalid), env)).status, 400);
  }
});

test("an iPhone can mute one sleeping Mac, keep other phones and chats live, and opt back in", async () => {
  const { env } = setup();
  env.SECONDARY_ENVIRONMENT_ID = "air";
  env.SECONDARY_PUBLISH_TOKEN = "air-secret";
  const phone = {
    token: env.HALO_DEVICE_TOKEN,
    environment: "production",
    topic: "com.columbuslabs.halo",
  };
  const other = { ...phone, token: "cd".repeat(32) };
  const beat = (sentAt) =>
    worker.fetch(
      heartbeatReq(
        {
          environmentId: "air",
          sentAt,
          devices: [phone, other],
        },
        "Bearer air-secret",
      ),
      env,
    );
  await beat(fixedNow);
  await worker.fetch(heartbeatReq({ environmentId: "env/1", sentAt: fixedNow }), env);
  const sent = [];
  globalThis.fetch = async (url, options) => {
    sent.push([url.split("/").pop(), JSON.parse(options.body).aps.alert.title]);
    return new Response(null, { status: 200 });
  };
  const mute = (method, token) => {
    const proof = NodeCrypto.createHash("sha256")
      .update(JSON.stringify(["halo-status-preference", "air", token]))
      .digest("base64url");
    return worker.fetch(
      new Request("https://example.test/v1/status-mute", {
        method,
        headers: { Authorization: `Bearer ${proof}` },
      }),
      env,
    );
  };
  assert.equal((await mute("PUT", "ff".repeat(32))).status, 403);
  assert.equal((await mute("PUT", phone.token)).status, 200);
  vi.setSystemTime(fixedNow + 660000);
  await worker.scheduled({}, env);
  assert.deepEqual(sent.sort(), [
    [phone.token, "Halo is offline"],
    [other.token, "Halo is offline"],
  ]);
  sent.length = 0;
  await beat(fixedNow + 660000);
  assert.deepEqual(sent, [[other.token, "Halo is back online"]]);
  await worker.fetch(
    req(
      { ...event, environmentId: "air", devices: [phone], occurredAt: fixedNow + 660000 },
      "Bearer air-secret",
    ),
    env,
  );
  assert.equal(sent[1][0], phone.token);
  sent.length = 0;
  assert.equal((await mute("DELETE", phone.token)).status, 200);
  vi.setSystemTime(fixedNow + 1320000);
  await worker.scheduled({}, env);
  assert.deepEqual(sent, [
    [phone.token, "Halo is offline"],
    [other.token, "Halo is offline"],
  ]);
});
