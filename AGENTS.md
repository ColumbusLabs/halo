# T3 Code

T3 Code is a minimal GUI for coding agents. A Node WebSocket server connects web, desktop, and mobile clients to provider CLIs and SDKs.

You can think of T3 Code as an open source "bring-your-own-subscription" alternative to apps like Claude Desktop, Codex App, Cursor Glass and Conductor.

## What makes T3 Code special?

We have over 500,000 users who love T3 Code. It's important we maintain the things they love as we continue to iterate on the product. Here's a brief list of the things we can never compromise on.

### 1. Open at the core

T3 Code is truly open. We share our roadmap, we share how we think about things, and of course we share all our code. A large number of our users run forks (our MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](TRADEMARK.md)). We work in the open, and should strive to stay that way.

### 2. Performance without compromise

Lots of apps have gotten bogged down with bad tech decisions and "slop". We have not, and we're proud of the performance of T3 Code. We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.

### 3. Remote ready

The architecture of T3 Code's websocket layer (`t3`) enables a lot of awesome remote features. These have become core to the product. Whether users are connecting directly over their local network, using Tailscale, or leaning in fully with T3 Connect (our tunnel solution, also in this repo), we need to make sure new features are properly supported.

### 4. Multi-surface

T3 Code has 3 key app surfaces: **web**, **desktop**, and **mobile**.

**Web** is kind of two surfaces, as we have the public facing "app.t3.codes" as well as locally hosting the web app through the `t3` command. Both need to be supported by all new features where reasonable.

**Desktop** is the main surface most users install first. It's a full Electron app that bundles the server runner as well. The desktop app can also be used as the host server, allowing remote connections from app.t3.codes or the mobile app.

**Mobile** is a React Native app for both iOS and Android, available on the App Store and Google Play. The mobile app allows for connecting to any T3 Code server to control work remotely.

## A note from Theo

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most T3 Code contributions will come from T3 Code itself, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the T3 Code instance that the contributor is using.

## Before you propose or ship

- **Fix the cause before adding UI.** Try a better default, automatic detection, or removing the confusing state. Don't propose new steps, settings, warnings or badges unless asked. Honest errors and a warning before deleting data are fine. Never make the everyday view worse for a rare case.
- **Protect the core paths:** startup, opening a thread, sending a message, starting a turn, streaming. If the normal case now waits on anything new, time it before and after in a repo the size of this one and put both numbers in the PR. A rare bug does not justify a delay on every message.
- **Protect mobile updates and GitHub quota.** Before you call a PR ready, check whether it changes the `apps/mobile` native fingerprint or makes more GitHub requests. If it does, say so first.
- **Don't kill the user's work.** Restarting a provider session can kill dev servers, databases and jobs. Before a restart the user didn't ask for (compaction, suggestions, updates, cleanup), check for them and skip it if any are running.
- **Don't bury the cost.** Right after the problem and fix, say what gets slower, restarts, disappears, changes by default, or went untested on a main path. Use plain words. If there is nothing, add nothing.
- **Trust the model.** Give agents the goal, context and tools, and try the simplest instruction first. Add prompt rules, output repair or restrictions only for a failure you have seen in a current model.
- **Keep the diff the size of the ask.** If it doubles, stop, look for a simpler design, and tell the developer. Fix review findings a real user would hit, plus data loss and your own regressions. Decline the rest with a reason. Never edit review rules to pass review.
- **Don't rewrite Theo's words.** If `git blame` shows Theo last touched any copy (docs, FAQ, descriptions), warn the contributor and get Theo's approval before changing it. Removals are usually fine, but be careful.
- **Finish the job.** "Revert it" includes opening the PR, with no screenshots. If it isn't clear what to revert, ask first. Say "fixed" only after you saw it fail and then pass. If a change touches saved data or sign-in, test it on a copy of an existing install.

## Protect the running app

Use your judgment on defaults. If the developer's request conflicts with a rule here, follow the request and say which rule you broke. Still ask before losing data, opening a security hole, touching the live install, publishing a release, or changing other people's PRs.

- Keep `~/.t3/userdata` read-only. Never serve from it, clean it up or symlink it into dev. Copy settings or secrets only when needed. Linked worktrees seed automatically from small databases.
- For fresh history, stop the target dev server and check disk space first. Migration replaces the destination database with a filtered snapshot of `statev2.sqlite`. In a linked worktree, run `vp run migrate-dev-db`. In a plain clone or main checkout, run `vp run migrate-dev-db --base-dir .t3` then `vp run dev --home-dir .t3` from the repo root.
- Keep servers, Metro and builds attached to your shell unless asked otherwise. Use the harness stop command (`vp` may leave children running). Never kill by name, path or pattern. Only kill a PID captured at launch or, on Linux, the owner of your port from `ss -H -ltnp` after verifying `/proc/<pid>/cwd` is your worktree.
- Bound ad hoc build, bundle and replay loops. On Linux use `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>`. Where unavailable, cap item count and runtime. After exit 137, shrink the job before retrying.

## Working locally

- Wait while `.t3/setup-running` names a live PID. Never race installs. Check `.t3/setup-failed` for errors. If no `.t3/setup-*` marker exists, run `vp i`. Put extra worktrees next to this one and remove them when done.
- [Dev setup, ports and auth](docs/operations/00_development.md). Keep browser dev single-origin for remote users. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset.
- To share, run `vp run dev --share --home-dir .t3` from the repo root and give the user the full `pairingUrl:` unopened. Never consume their link or configure `tailscale serve` manually. Mint a replacement with `node apps/server/src/bin.ts pair --base-dir .t3` from the same root.

## Hit every surface

The most common defect here is fixing only the path you tested.

- Ship user-visible changes together on web, desktop (Electron wraps web), `apps/mobile` and `apps/mobile-nitro`. Follow [client parity](docs/internals/18_client-parity.md). Only platform-specific work or a missing existing feature excuses an omission. Never defer a client on a new feature. Core shortcuts include iPad hardware keyboards on both mobile clients.
- Check chat, Settings, command palette and keybindings. Every way in needs a way out and a way to see it (snooze, find snoozed threads, unsnooze). Check local, remote, relay and tunnel use across devices and environments.
- Decide support for each [provider adapter](docs/internals/03_providers.md). Gate behavior on capabilities and keep accounts separate by provider instance.
- Put non-rendering client logic in `packages/client-runtime` even for one client. Search the runtime and every app for copies and fix them together.
- Add each command field to both the wire schema in `packages/contracts` and the matching MCP input. Expose user commands through a shared service reachable by MCP and scheduled tasks.
- [Translate UI changes](docs/internals/14_i18n.md). Run `vp run i18n:generate` in each affected app (`apps/web`, `apps/desktop`, or `apps/mobile` for both mobile clients). Translate the catalogs and run `vp run i18n:check` at the root. Marketing uses `apps/marketing/src/i18n`.

## Taste

Consult the [internal docs](docs/README.md#internals) for unfamiliar constraints or when crossing a trust boundary.

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb. Prefer inferred types. Avoid `any`.
- Keep contracts to schemas and small derived helpers. Use `packages/shared` subpath exports for server/client utilities. No barrel exports in `packages/shared`.
- In `apps/server`, keep transport handlers thin. Use [Effect services](docs/internals/02_effect-services.md) with `Effect.fn("Service.operation")`. For Effect API questions see `.repos/effect/LLMS.md`. Never edit or import vendored `.repos/` references. For sparse checkouts use `git show origin/main:.repos/<path>`.
- Client mutations use `createEnvironmentRpcCommand`. Declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI with `permissionAtom` and enforce access on the server. Keep raw RPC clients inside `rpc/`.
- [Web UI primitives](docs/internals/10_web-ui.md) own their styling. Derive state during render and act in handlers. Reserve effects for external synchronization and explain each with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`. Avoid continuously repainting animations. They peg the GPU on high-refresh displays.
- Read [SECURITY.md](SECURITY.md) before audits or report triage. For auth, MCP, guest links and assets, check the [trust boundaries](docs/internals/04_environment-auth.md).

## Verifying

- GitHub Actions is reserved for upstream integration. Sync bot PRs auto-merge when `Halo CI` passes for the current head and the branch is up to date. Put manual upstream conflict resolutions on `halo/upstream-resolution/` branches so their pushes run the same check.
- The Halo upstream sync checks T3 Code on a daily schedule, and again each time a sync PR merges, and opens a PR through the Halo sync GitHub App. It merges translation catalogs by key, keeps Halo's side of conflicting hunks in Halo's docs, and moves new upstream workflows into `.github/upstream-workflows`. When other files conflict, it lands the newest upstream commit that still merges and names the first blocking commit. Use the Halo upstream sync state on the base commit (`conflict <upstream> at <blocking>`) to find unresolved work. The workflow's default dry run previews this without writing that state or opening a PR.
- Keep Halo's changes out of upstream's way so the sync stays automatic: put Halo behavior in Halo-owned modules with thin hook-ups in upstream files, test it in Halo-owned test files (`*.halo.test.*`) instead of editing upstream tests (when Halo changes behavior an upstream test checks, list that test in the package's `vite.halo.ts` and leave its text as upstream wrote it), and add Halo strings rather than rewording upstream ones.
- Halo diverges from upstream on purpose in a few places; keep these unless Zach changes them:
  - **Thread feed fold.** Every assistant message stays visible and only tool work between messages folds, with Halo's labels, and delegated tasks are named for the model that ran them. It lives in Halo-owned `apps/mobile/src/lib/threadActivity.ts` and, on web and desktop, `apps/web/src/components/chat/haloTurnFolds.halo.ts`, each with its test; never port it into `packages/client-runtime/src/work-log/threadFeed.ts`. Because every assistant message stays visible, `packages/client-runtime/src/state/environmentThreads.ts` leaves `deferWork` on while setting `deferTurnsDisabled` to `true` (and `packages/client-runtime/vite.halo.ts` skips upstream tests that expect deferred turns). Halo's mobile timeline also reads `visibleTurnItemsAtom` rather than upstream's list that holds while text streams, because the fold's live headlines read streamed text (`useHaloTimelineVisibleTurnItems`).
  - **Composer.** Images and videos appear in the attachment strip. Documents get an inline text reference. On web and desktop the rule lives in `apps/web/src/components/chat/haloComposerMedia.halo.ts`, and running work shows moving dots instead of a brain (`HaloWorkingDots.halo.tsx`). On web and desktop the composer copies Antigravity's: the context strip sits above the input in a tray with a project label, the model chip follows `+`, and permissions are always named beside the mic (`haloComposerLayout.halo.ts`).
  - **Send later.** Holding Send on mobile, or right-clicking it on web and desktop, schedules the message. The server holds the client's exact request and releases it through the normal message intake, so a held message never touches upstream's thread tables until it sends. It lives in Halo-owned `apps/server/src/orchestration-v2/haloSendLater.halo.ts`, `packages/contracts/src/haloSendLater.halo.ts`, `packages/client-runtime/src/{operations,state}/haloSendLater.halo.ts`, and each app's `haloSendLater.halo.ts` and `*HeldMessages.halo.tsx`.
  - **Model presets.** Presets live in each server's `haloModelPresets` setting, so desktop and phone share one list; the composer's model chip opens the preset rail (`apps/web/src/components/chat/ModelPresetRail.halo.tsx`, `apps/mobile/src/features/threads/environmentModelPresets.halo.ts`). A phone's older local presets reach the server only through `migrateHaloModelPresets`, which the server applies under its settings write lock while no list is saved; never send them as a plain `haloModelPresets` patch.
  - **Web and desktop sidebar.** Chats are listed as in the mobile drawer (by project, priority or date, with History). It lives in Halo-owned `apps/web/src/components/sidebar/*.halo.*`, switched on in `Sidebar.tsx` by `HALO_SIDEBAR`; the upstream Working and Settled shelves stay off behind it.
  - **Hover to peek.** On web and desktop, resting the mouse on the toggle of a closed sidebar or thread details card floats it over the chat until the mouse leaves; a click keeps it open. A peek never writes the saved open state. It lives in Halo-owned `apps/web/src/lib/haloHoverPeek.halo.ts` and `apps/web/src/components/ui/haloSidebarPeek.halo.ts`.
  - **Links and tool rows.** They show file names, not full paths.
  - **iPhone tabs.** iPhone uses an Issues · Chats · Settings · Usage tab bar. Issues reads directly from Linear. Pull requests live under Settings → Workspace. The tab layout and Linear client live in Halo-owned `apps/mobile/src/features/issues/*halo.*`, `features/chats`, `features/layout/workspace/halo-phone-tabs*.ts`, and `features/settings/haloSettingsSections.ts`; iPad and Android keep upstream navigation. On web and desktop, Issues opens the same Linear workspace (`apps/web/src/components/issue/HaloLinear*.halo.tsx`), with upstream's page under Trackers; it reaches Linear only through `apps/server/src/issue/haloLinearProxy.halo.ts`, so the key never reaches a browser.
  - **iPhone connection status.** In Chats the Halo title stays and the status sits under it; once retries keep failing, a tap retries instead of opening settings. It lives in Halo-owned `apps/mobile/src/features/chats/HaloConnectionTitle.halo.tsx` and `haloConnectionStatus.halo.ts`. On iOS `apps/mobile/src/connection/runtime.ts` caps the retry wait at 10 seconds.
  - **Quiet resume.** For a few seconds after launch or a return from the background, a routine reconnect or sync shows no status in the Chats title, thread rows, the thread header, or live activity rows; a problem that lasts longer shows as before. It lives in Halo-owned `apps/mobile/src/state/resumeQuiet.halo.ts`, with thin hook-ups in `App.tsx`, `state/threads.ts`, `WorkspaceConnectionTitle.tsx`, and `ThreadRouteScreen.tsx`. Web and desktop do the same in `apps/web/src/state/haloResumeQuiet.halo.ts`.
  - **Streaming motion.** Replies roll in word by word, the feed glides to follow them instead of stepping a line at a time, and a reply's actions fade in once it finishes. It lives in Halo-owned `apps/mobile/src/native/streamingReveal.halo.ts`, `native/streamingMarkdownFastPath.halo.ts`, `native/revealActivity.halo.ts`, `features/threads/feedEndGlide.halo.tsx`, `features/threads/freshReplyRows.halo.ts`, and `apps/mobile/modules/halo-native-controls/ios/HaloFeedScrollSmootherView.swift`. LegendList sizes an unmeasured row at its item type's running average, so new tail replies get their own item types; see `freshReplyRows.halo.ts` before changing `getItemType`. The mobile glide is iOS-only, like the feed's custom scroll view. Web and desktop have their own ports in `apps/web/src/components/chat/` (`haloStreamingReveal.halo.ts`, `HaloPacedMarkdown.halo.tsx`, `haloFeedGlide.halo.ts`).
  - **Mobile look.** The iOS app follows Claude's iOS chat in type and greys while keeping Halo's layout: Instrument Sans is the default font (System and DM Sans stay in Settings; Android keeps DM Sans), replies are 17/24, the feed's secondary labels use the 15/20 `text-md` step, and dark mode's muted text is a neutral grey. A `text-*` name tailwind-merge doesn't know as a size is read as a colour and dropped, so new steps need sized names like `md`.
  - **Web and desktop look.** Instrument Sans and Halo's charcoal and light surfaces are the defaults, from `apps/web/src/haloTheme.halo.css` and `packages/shared/src/themePalettes.halo.ts`. Settings that do nothing in Halo are hidden by `apps/web/src/components/settings/haloHiddenSettings.halo.ts`.
  - **Mac integration.** Dock and menu actions, notifications with Approve and Deny, and the launch background live in `apps/desktop/src/window/halo*.halo.ts` and `apps/desktop/src/ipc/methods/haloMacNotifications.halo.ts`, reached through a separate `haloDesktopBridge` so upstream's `DesktopBridge` contract stays untouched.
  - **Live dots.** The live indicator's dots morph like Claude's, drawn by Core Animation in `apps/mobile/modules/halo-native-controls/ios/HaloLiveDotsView.swift` and played from precomputed tables at 30fps; older builds and Android keep the hopping JS dots. They are the one sanctioned exception to "no continuously repainting animations": keep them out of the app process and stopped when hidden, unfocused, backgrounded, or under Reduce Motion. A chat only waiting on its agents is not running work: its row on the phone and in the desktop sidebar shows a still dashed circle in its lead model's colour (`haloThreadRowWaitingColor`, `HaloWaitingIcon.halo.tsx`). On the phone, every dot that stands for agents wears their model's colour, and the pill and work row use the chat's own when the running agents differ (`HaloRunningAgentsDot.halo.tsx`, `HaloSubagentStatusDot.halo.tsx`).
  - **No T3 Connect.** Halo reaches its Mac over the network or Tailscale. `apps/mobile/app.config.ts` leaves the Clerk and relay config empty, and `scripts/halo-desktop-release.ts` blanks them for desktop builds, even when the repo's `.env` sets them.
  - **Claude MCP startup.** Claude sessions with servers added in Halo's settings wait 8 seconds, not 30, for them to connect, then start without a stuck one and name it in chat. It lives in `apps/server/src/orchestration-v2/Adapters/haloClaudeMcpStartup.halo.ts`.
  - **Desktop identity.** Halo desktop replaces the official app on the Mac, so it changes only what people see and what signs and updates it (name, `com.columbuslabs.halo.desktop`, icon, DMG art, permission prompts, update feed) and keeps T3 Code's data identifiers: the `~/.t3` home, the `t3code-v2` profile, the `t3code` URL scheme, and the `t3` command. Identity lives in Halo-owned `apps/desktop/src/haloDesktopIdentity.halo.ts`, `scripts/lib/halo-desktop-build.ts`, and `apps/desktop/resources/halo/`. Inside the app, `haloProductName` renames "T3 Code" to "Halo" without editing upstream catalogs: English is derived at build time (`apps/web/vite/haloEnglishWording.halo.ts`) and other locales as they load; T3's own services (T3 Connect, T3 Chat) keep their names. Releases are Apple silicon only and come from `scripts/halo-desktop-release.ts`: each T3 Code release ships under its own version, and an early Halo release is `<next patch>-halo.<n>` so the next T3 Code release still supersedes it. Builds cut from `origin/main` (carrying any upstream `main` migrations merged past the latest stable tag), so switching back to official T3 Code on `~/.t3` may require T3 Code Nightly until the next official stable catches up.
- Define Halo Actions in `.github/workflows/`. The inherited T3 Code workflow files in `.github/upstream-workflows/` are inactive test fixtures. Run native mobile CI for iOS only.
- Match verification to the risk of the change—do not over-test simple or routine edits. Run targeted tests where necessary (`vp test run <files>`, adding `-t "<name>"` for large files; use the repo's `./node_modules/.bin/vp` when running inside a package subdirectory so Vitest doesn't load a second global `vite-plus` instance) and package-level `vp run typecheck` (`effect-tsgo tsrs --noEmit`) only when types or signatures change non-trivially. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Skip `vp run check:changed` on simple or routine changes—the pre-commit hook already runs format, lint, and knip, and CI owns the full suite. Reserve `vp run check:changed <base-ref>` for larger, cross-package, or higher-risk changes, or when asked. **Do not run repo-wide checks** (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless asked.
- Follow [15_testing.md](docs/internals/15_testing.md) for what to test (and what to skip—no new tests for simple wiring, static props, or routine UI tweaks), bug-fix proof, draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Before changing model-facing instructions, MCP descriptions or schemas, or generated titles, read [evals/README.md](evals/README.md) and run the relevant evals. For behavior bugs add a case that fails before the fix and passes afterward.

## Pull requests

- For ordinary Halo changes, run focused checks locally and use the ColumbusLabs account to push to the default branch when the developer authorizes delivery. If the developer asks for a PR, open it ready for review. Halo's hosted CI is reserved for upstream integration.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. End with the model and harness that did the work.
- For Halo UI changes, attach before/after images and a short recording of motion or timing when available. Open the requested PR if evidence is missing and record what still needs verification in its body. Upload evidence to GitHub and keep PR-only assets out of the repository.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Correct outdated guidance in place. Most changes need no new docs.

- Keep `docs/internals/` for durable decisions, cross-component constraints and traps the code can't explain. Link to source. Skip field lists, control flow, file catalogs and PR summaries. Comment only on a constraint the code cannot show (1–4 lines).
- `docs/user/` helps users accomplish tasks. Maintainer runbooks belong in `docs/operations/`. Track work in issues or project items. Keep plans, research and scratch files outside the worktree.
