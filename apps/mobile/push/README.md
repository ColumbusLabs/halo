# Halo push pilot

The Mac watcher reads the stock T3 Code 0.1.13 shell stream with an
`orchestration:read` session. It reports root and fork turn completions,
turn failures, and actionable approval and input requests. Tapping a request
opens the thread that owns it, including a subagent in a fork. The official
desktop app provides the execution events over its existing authenticated API.

Alerts name the thread, or its project while the thread is still untitled. A
completed turn shows the start of the agent's final reply, read from the thread
when the turn ends. A failure shows the start of its error. If the reply can't
be read within three seconds, the alert goes out without it. The title and
preview pass through the Worker and Apple's push service; D1 never stores them.
Set `"previews": false` in the watcher configuration to send only generic alert
text and the encoded Halo thread route.

Paired iPhones with iOS notification permission automatically register their
APNs device token, APNs environment (`production` or `sandbox`), and Halo
bundle ID (`com.columbuslabs.halo`, `.preview`, or `.dev`) with every connected
Halo server over the `halo.push.registerDevice` RPC. The server persists up to
10 registered devices in `~/.t3/halo-push/devices.json` (or
`$T3CODE_HOME/halo-push/devices.json`), and the watcher reads fresh entries
(updated within the last 30 days) on each publish attempt. When `devices.json`
has no active devices, the watcher omits `devices` and the Worker falls back to
the legacy `HALO_DEVICE_TOKEN` secret. If APNs reports an invalid device token
(`Unregistered`, `BadDeviceToken`, or `DeviceTokenNotForTopic`), the Worker
returns `invalidTokens` and the watcher prunes those tokens from
`devices.json`.

The Worker stores only event receipts in D1 (per device when `devices` are
sent, or the original event receipt key for the legacy secret fallback). The
Apple key, environment identifier, publisher secret, and optional fallback
device token are Worker secrets. A watcher reconnect uses the shell's resume
cursor where available and holds queued approvals and input until it confirms
which requests still need attention. A process restart reconciles the latest
shell state within the five-minute alert lifetime, so a newer turn can
supersede an event missed while the process was stopped.

## Deploy the Worker

Copy `wrangler.example.jsonc` to a local `wrangler.jsonc` and set the D1 ID.
Keep the local config outside Git. Apply `migrations` to the named D1 database
with Wrangler, then deploy `worker.mjs`. Use a Columbus Labs production APNs
key scoped to `com.columbuslabs.halo`.

Set `PUBLISH_TOKEN` to a random shared secret. Set `HALO_ENVIRONMENT_ID` to
the stock T3 environment ID, `APNS_KEY_ID` and `APNS_PRIVATE_KEY` to the scoped
Apple key, and optionally `HALO_DEVICE_TOKEN` as a single-device fallback when
no phones have registered in `devices.json` yet. Use Wrangler's secret input to
pass these values. The Worker exposes `GET /health` and the authenticated
`POST /v1/events`. A worker health response verifies the route is up. An
accepted push and an alert on the phone verify production delivery.

For an upgrade to multi-device delivery, no new D1 migration is required.
Follow this order:

1. Deploy the updated Worker first (it accepts both legacy single-device events
   and multi-device `devices` arrays).
2. Reinstall the Mac watcher (`pnpm halo:push:install` /
   `vp run halo:push:install`) so it reads `~/.t3/halo-push/devices.json` and
   prunes `invalidTokens`.
3. Install the updated Halo iOS app build so paired iPhones automatically
   register their APNs tokens with the server.

If the watcher is upgraded before the Worker, an older Worker rejects events that
carry `devices`; the watcher then resends each such event once without them, so
it still reaches the device in `HALO_DEVICE_TOKEN`.

The hourly trigger prunes up to 1,000 receipts older than seven days per run
and skips active leases. Keep the trigger from the example in the deployment
config. For a rollback, restore the previous watcher before the previous Worker
so queued events only use fields the older Worker accepts.

## Run the watcher

Pair through the stock desktop settings with only the thread-read scope.
Exchange the one-time pairing code for an environment bearer token and keep
the bearer in a private configuration file outside the repository (default:
`~/.config/halo-push/watcher.json`). Never reuse the official mobile client's
session.

```json
{
  "origin": "http://127.0.0.1:3773",
  "t3Token": "<read-only T3 bearer>",
  "pushUrl": "https://halo-push.<account>.workers.dev/v1/events",
  "publishToken": "<the Worker's PUBLISH_TOKEN>",
  "environmentId": "<the Worker's HALO_ENVIRONMENT_ID>",
  "previews": true
}
```

Install the self-contained LaunchAgent bundle from the repository root:

```sh
vp run halo:push:install
# Or with a custom config file:
vp run halo:push:install -- --config /path/to/watcher.json
```

The installer builds a standalone bundle into `~/.t3/halo-push/watcher.mjs`,
writes logs to `~/Library/Logs/halo-push.log`, and loads the per-user
LaunchAgent (`com.columbuslabs.halo-push`). Re-run `vp run halo:push:install`
after pulling watcher changes to update the installed bundle.

Check status or uninstall the LaunchAgent:

```sh
vp run halo:push:status
vp run halo:push:uninstall
```

For foreground development against the git checkout, set `HALO_PUSH_CONFIG` to
the config file path and run:

```sh
vp run --filter @t3tools/mobile push:watch
```

The watcher writes a private checkpoint beside the configuration and
reconnects when T3 Code restarts. To stop accepting events, uninstall the
LaunchAgent, stop the watcher, or rotate the Worker publisher secret. Test
delivery and thread navigation on a locked iPhone with an existing reachable
Halo environment.

Reconnects back off exponentially from 5 seconds up to 5 minutes and reset to
5 seconds once a session synchronizes. Repeated identical failures are logged
once an hour, and each log line starts with an ISO-8601 UTC timestamp.

Run the focused tests from `apps/mobile`.

```sh
vp test run push/
```
