# Halo push pilot

The Mac watcher reads the local Halo shell stream with an
`orchestration:read` session. It reports finished root and fork turns, turn
failures, and actionable approval and input requests. Tapping a request opens
the thread that owns it, including a subagent in a fork. The desktop
app provides the execution events over its existing authenticated API.

**Only when finished or waiting on you** is on by default, under Settings →
Notifications on the phone. It applies per server and the watcher reads changes
live. A finished alert waits until the chat's subagents, awaited background
work, and progress wakes are done, then 5 more seconds in case the agent starts
another turn. Approvals, questions, and failures alert at once, and a wait
outside the chat, such as a sign-in link, alerts as an input request. A command
left running without the agent marking it awaited does not hold the alert. With
the setting off, an alert goes out at the end of every turn.

On Halo servers, scheduled-task runs are muted by default, including failure,
approval, and input alerts. Turn on **Automation notifications** in Scheduled
Tasks settings to receive them. The watcher reads changes live through the same
read-only session. Manual runs in the same chat continue to send alerts.

The watcher skips successful completion alerts while Halo is frontmost on
the unlocked Mac and there has been input in the last five minutes. If it
cannot check Mac activity, it sends the alert. Failures and requests still
reach the phone.

Alerts name the thread, or its project while the thread is still untitled. A
completed turn shows the start of the agent's final reply, read from the thread
when the alert goes out. A failure shows the start of its error. If the reply can't
be read within three seconds, the alert goes out without it. The title and
preview pass through the Worker and Apple's push service; D1 never stores them.
Set `"previews": false` in the watcher configuration to send only generic alert
text and the encoded Halo thread route.

On iOS, approval notifications for `command`, `file-read`, `file-change`, and
`permission` requests include **Approve** and **Deny** action buttons (using the
`HALO_APPROVAL` notification category); `mcp-elicitation` and `user_input`
notifications do not show action buttons. **Approve** answers with _Allow once_
(`accept`) semantics and **Deny** answers with `decline`. Both buttons require
unlocking the iPhone and open Halo to the owning thread while delivering the
response. Using approval action buttons requires the updated Worker, Mac
watcher, and Halo iOS app together (older watchers omit `requestKind` and keep
plain approval alerts).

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

The Worker stores event receipts in D1 (`notification_events`, per device when
`devices` are sent, or the original event receipt key for the legacy secret
fallback) and watcher heartbeat state in D1 (`watcher_heartbeats`, including the
latest active device tokens so offline alerts can be sent without the Mac). The
Apple key, environment identifier, publisher secret, and optional fallback
device token are Worker secrets. A watcher reconnect uses the shell's resume
cursor where available and holds queued approvals and input until it confirms
which requests still need attention. A process restart reconciles the latest
shell state within the five-minute alert lifetime, so a newer turn can
supersede an event missed while the process was stopped.

While synchronized with Halo, the watcher posts a heartbeat every minute to
`POST /v1/heartbeat` (and immediately upon synchronization) with its active
device list. If no heartbeat arrives for 10 minutes, the Worker's five-minute
cron trigger sends an offline alert (`Halo is offline`) to the stored devices
(or `HALO_DEVICE_TOKEN` when no devices are stored). When the watcher checks in
again, the Worker sends a recovery alert (`Halo is back online`). Intentional
stops (`SIGTERM`/`SIGINT`, such as uninstalling or restarting the LaunchAgent)
mark the environment paused so they do not trigger an offline alert, whereas Mac
sleep, crashes, Halo exiting, or network loss do. Set `"offlineAlerts": false`
in the watcher configuration to pause heartbeats and disable offline/online
alerts.

The iPhone Environments switch controls offline and recovery alerts for that
phone and Mac. The phone sends a token-derived credential to the push Worker
directly, so a sleeping Mac can be muted. A failed sync retries on foreground
or network changes. Turning the switch back on removes the phone mute. A
watcher-wide pause still takes precedence. Chat alerts are independent.

Apply migration `0004_status_mutes.sql` before deploying the updated Worker,
then update the iOS app. The Worker validates preferences against the latest
heartbeat devices, including the primary Mac's legacy fallback.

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
`POST /v1/events` and `POST /v1/heartbeat`. A worker health response verifies
the route is up. An accepted push and an alert on the phone verify production
delivery.

For an upgrade to offline/online heartbeat alerts, follow this order:

1. Apply migration `0003` (`migrations/0003_watcher_heartbeats.sql`) to the D1
   database with Wrangler.
2. Update the cron trigger in your local `wrangler.jsonc` to every 5 minutes
   (`"crons": ["*/5 * * * *"]`).
3. Deploy the updated Worker (`worker.mjs`).
4. Reinstall the Mac watcher (`pnpm halo:push:install` /
   `vp run halo:push:install`).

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
it still reaches the device in `HALO_DEVICE_TOKEN`. Heartbeats against an older
Worker return `404`, which the watcher logs once and stops sending until
restarted.

The five-minute trigger prunes up to 1,000 receipts older than seven days per
run (skipping active leases) and checks `watcher_heartbeats` for stale unpaused
environments. Keep the trigger from the example in the deployment config. For a
rollback, restore the previous watcher before the previous Worker so queued
events only use fields the older Worker accepts.

## Connecting a second Mac

Keep the first Mac’s secrets intact. Set Worker secrets `SECONDARY_ENVIRONMENT_ID`
and `SECONDARY_PUBLISH_TOKEN` to the second Mac’s environment ID and a separate
random token. Use that pair in the second watcher’s configuration. Each watcher
can publish only for its own environment. The second Mac requires registered
devices and never falls back to the first Mac’s legacy device token.

## Run the watcher

On each Mac, create a one-time pairing code with only the thread-read scope
in Sharing & access, or run `t3 auth pairing create --scope orchestration:read`
locally. Put the code in `pairingCode` in a private configuration file outside
the repository (default `~/.config/halo-push/watcher.json`, mode `0600`).
Use a separate random publish token for each Mac. Never reuse a phone session.

On hosts supporting renewable device sessions, the watcher exchanges the code
once and replaces it with a key-bound token and private key in the same file.
The watcher renews with the local server before expiry and on reconnect. No
scheduled CLI command is needed. Revoking the device in Sharing & access stops
renewal. After revocation or 30 days without renewal, remove `t3Token` and
`dpopPrivateKey`, add a fresh `pairingCode`, and reinstall the watcher.

Existing bearer-only configurations still work until their token expires.
To migrate, replace `t3Token` with `pairingCode` and reinstall, then revoke the
old watcher session after confirming synchronization.

```json
{
  "origin": "http://127.0.0.1:3773",
  "pairingCode": "<one-time thread-read pairing code>",
  "pushUrl": "https://halo-push.<account>.workers.dev/v1/events",
  "publishToken": "<the Worker's PUBLISH_TOKEN>",
  "environmentId": "<the Worker's HALO_ENVIRONMENT_ID>",
  "previews": true,
  "offlineAlerts": true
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
