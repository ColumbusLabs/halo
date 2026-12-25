# T3 Code

T3 Code is a minimal GUI for coding agents. A Node WebSocket server wraps provider CLIs and agents (Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot) and serves web, desktop, and mobile clients.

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

## Terminology

- **you** = the agent reading this file. **we / us / maintainers** = Theo, Julius, and the people building T3 Code. **user** = person driving coding agents in T3 Code. **agent** = coding agent running inside T3 Code.
- Domain terms (environment, project, thread, turn, provider, checkpoint, etc.): [00_glossary.md](docs/internals/00_glossary.md).

## The four ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.t3/userdata` is the developer's real T3 Code database, in use while you work. Reading or copying from it is fine. Never start a server against it, never open it read-write, never clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.
4. **Unbounded loop scripts.** Cap ad hoc scripts that build, bundle, or replay data in a loop. Filling RAM gets other agents' sessions killed too. On Linux, wrap the command: `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>` (`--scope` keeps it in your shell rather than detaching; `-k 10` kills it if it ignores SIGTERM). Where unavailable, cap item count and run time. After an unexpected kill (exit 137), make the job smaller before you run it again.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling any feature or fix done, walk this list and fill in the PR's **Surfaces** section (the `Surface Parity` review check reads it):

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), `apps/mobile` (React Native, shipping today) and `apps/mobile-nitro` (Nitro UI, the future mobile client). Every feature or user-visible change ships on all of them in the same PR; a follow-up, "deferred" or "separate PR" is never a reason to skip one, only the reasons in [18_client-parity.md](docs/internals/18_client-parity.md) are (platform-bound work, or a client that lacks the changed feature, never for a new feature). Core-command keyboard shortcuts belong on both mobile clients (iPad hardware keyboards).
- **Shared logic.** Non-rendering logic goes in `packages/client-runtime`, never a new copy in an app, even if only one client uses it today. Before fixing such logic in one app, search the other apps and `client-runtime` for a copy and fix every copy, or replace them with the shared version.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers are service methods reachable by MCP tools and scheduled tasks, not inline handler code. A new field on a user command reaches the matching MCP tool's input too.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze, close/reopen). A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel; multi-device and multi-environment.
- **Languages.** Translate user-facing copy in `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `vp run i18n:check`) and `apps/marketing/src/i18n`. See [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Verifying

- GitHub Actions is reserved for upstream integration. Sync bot PRs auto-merge when `Halo CI` passes for the current head and the branch is up to date. Put manual upstream conflict resolutions on `halo/upstream-resolution/` branches so their pushes run the same check.
- The Halo upstream sync checks T3 Code on a daily schedule, and again each time a sync PR merges, and opens a PR through the Halo sync GitHub App. It merges translation catalogs by key, keeps Halo's side of conflicting hunks in Halo's docs, and moves new upstream workflows into `.github/upstream-workflows`. When other files conflict, it lands the newest upstream commit that still merges and names the first blocking commit. Use the Halo upstream sync state on the base commit (`conflict <upstream> at <blocking>`) to find unresolved work. The workflow's default dry run previews this without writing that state or opening a PR.
- Keep Halo's changes out of upstream's way so the sync stays automatic: put Halo behavior in Halo-owned modules with thin hook-ups in upstream files, test it in Halo-owned test files (`*.halo.test.*`) instead of editing upstream tests (when Halo changes behavior an upstream test checks, list that test in the package's `vite.halo.ts` and leave its text as upstream wrote it), and add Halo strings rather than rewording upstream ones.
- Halo diverges from upstream on purpose in a few places; keep these unless Zach changes them:
  - **Thread feed fold.** Every assistant message stays visible and only tool work between messages folds, with Halo's labels, and delegated tasks are named for the model that ran them. It lives in Halo-owned `apps/mobile/src/lib/threadActivity.ts` and, on web and desktop, `apps/web/src/components/chat/haloTurnFolds.halo.ts`, each with its test; never port it into `packages/client-runtime/src/work-log/threadFeed.ts`. Because every assistant message stays visible, `packages/client-runtime/src/state/environmentThreads.ts` leaves `deferWork` on while setting `deferTurnsDisabled` to `true` (and `packages/client-runtime/vite.halo.ts` skips upstream tests that expect deferred turns). Halo's mobile timeline also reads `visibleTurnItemsAtom` rather than upstream's list that holds while text streams, because the fold's live headlines read streamed text (`useHaloTimelineVisibleTurnItems`).
  - **Composer.** Images and videos appear in the attachment strip. Documents get an inline text reference. On web and desktop the rule lives in `apps/web/src/components/chat/haloComposerMedia.halo.ts`, and running work shows moving dots instead of a brain (`HaloWorkingDots.halo.tsx`). On web and desktop the composer copies Antigravity's: the context strip sits above the input in a tray with a project label, the model chip follows `+`, and permissions are always named beside the mic (`haloComposerLayout.halo.ts`).
  - **Model presets.** Presets live in each server's `haloModelPresets` setting, so desktop and phone share one list; the composer's model chip opens the preset rail (`apps/web/src/components/chat/ModelPresetRail.halo.tsx`, `apps/mobile/src/features/threads/environmentModelPresets.halo.ts`). A phone's older local presets reach the server only through `migrateHaloModelPresets`, which the server applies under its settings write lock while no list is saved; never send them as a plain `haloModelPresets` patch.
  - **Web and desktop sidebar.** Chats are listed as in the mobile drawer (by project, priority or date, with History). It lives in Halo-owned `apps/web/src/components/sidebar/*.halo.*`, switched on in `Sidebar.tsx` by `HALO_SIDEBAR`; the upstream Working and Settled shelves stay off behind it.
  - **Links and tool rows.** They show file names, not full paths.
  - **iPhone tabs.** iPhone uses an Issues · Chats · Settings · Usage tab bar. Issues reads directly from Linear. Pull requests live under Settings → Workspace. The tab layout and Linear client live in Halo-owned `apps/mobile/src/features/issues/*halo.*`, `features/chats`, `features/layout/workspace/halo-phone-tabs*.ts`, and `features/settings/haloSettingsSections.ts`; iPad and Android keep upstream navigation. On web and desktop, Issues opens the same Linear workspace (`apps/web/src/components/issue/HaloLinear*.halo.tsx`), with upstream's page under Trackers; it reaches Linear only through `apps/server/src/issue/haloLinearProxy.halo.ts`, so the key never reaches a browser.
  - **iPhone connection status.** In Chats the Halo title stays and the status sits under it; once retries keep failing, a tap retries instead of opening settings. It lives in Halo-owned `apps/mobile/src/features/chats/HaloConnectionTitle.halo.tsx` and `haloConnectionStatus.halo.ts`. On iOS `apps/mobile/src/connection/runtime.ts` caps the retry wait at 10 seconds.
  - **Quiet resume.** For a few seconds after launch or a return from the background, a routine reconnect or sync shows no status in the Chats title, thread rows, the thread header, or live activity rows; a problem that lasts longer shows as before. It lives in Halo-owned `apps/mobile/src/state/resumeQuiet.halo.ts`, with thin hook-ups in `App.tsx`, `state/threads.ts`, `WorkspaceConnectionTitle.tsx`, and `ThreadRouteScreen.tsx`. Web and desktop do the same in `apps/web/src/state/haloResumeQuiet.halo.ts`.
  - **Streaming motion.** Replies roll in word by word, the feed glides to follow them instead of stepping a line at a time, and a reply's actions fade in once it finishes. It lives in Halo-owned `apps/mobile/src/native/streamingReveal.halo.ts`, `native/streamingMarkdownFastPath.halo.ts`, `native/revealActivity.halo.ts`, `features/threads/feedEndGlide.halo.tsx`, `features/threads/freshReplyRows.halo.ts`, and `apps/mobile/modules/halo-native-controls/ios/HaloFeedScrollSmootherView.swift`. LegendList sizes an unmeasured row at its item type's running average, so new tail replies get their own item types; see `freshReplyRows.halo.ts` before changing `getItemType`. The mobile glide is iOS-only, like the feed's custom scroll view. Web and desktop have their own ports in `apps/web/src/components/chat/` (`haloStreamingReveal.halo.ts`, `HaloPacedMarkdown.halo.tsx`, `haloFeedGlide.halo.ts`).
  - **Mobile look.** The iOS app follows Claude's iOS chat in type and greys while keeping Halo's layout: Instrument Sans is the default font (System and DM Sans stay in Settings; Android keeps DM Sans), replies are 17/24, the feed's secondary labels use the 15/20 `text-md` step, and dark mode's muted text is a neutral grey. A `text-*` name tailwind-merge doesn't know as a size is read as a colour and dropped, so new steps need sized names like `md`.
  - **Web and desktop look.** Instrument Sans and Halo's charcoal and light surfaces are the defaults, from `apps/web/src/haloTheme.halo.css` and `packages/shared/src/themePalettes.halo.ts`. Settings that do nothing in Halo are hidden by `apps/web/src/components/settings/haloHiddenSettings.halo.ts`.
  - **Mac integration.** Dock and menu actions, notifications with Approve and Deny, and the launch background live in `apps/desktop/src/window/halo*.halo.ts` and `apps/desktop/src/ipc/methods/haloMacNotifications.halo.ts`, reached through a separate `haloDesktopBridge` so upstream's `DesktopBridge` contract stays untouched.
  - **Live dots.** The live indicator's dots morph like Claude's, drawn by Core Animation in `apps/mobile/modules/halo-native-controls/ios/HaloLiveDotsView.swift` and played from precomputed tables at 30fps; older builds and Android keep the hopping JS dots. They are the one sanctioned exception to "no continuously repainting animations": keep them out of the app process and stopped when hidden, unfocused, backgrounded, or under Reduce Motion.
  - **No T3 Connect.** Halo reaches its Mac over the network or Tailscale. `apps/mobile/app.config.ts` leaves the Clerk and relay config empty, and `scripts/halo-desktop-release.ts` blanks them for desktop builds, even when the repo's `.env` sets them.
  - **Claude MCP startup.** Claude sessions with servers added in Halo's settings wait 8 seconds, not 30, for them to connect, then start without a stuck one and name it in chat. It lives in `apps/server/src/orchestration-v2/Adapters/haloClaudeMcpStartup.halo.ts`.
  - **Desktop identity.** Halo desktop replaces the official app on the Mac, so it changes only what people see and what signs and updates it (name, `com.columbuslabs.halo.desktop`, icon, DMG art, permission prompts, update feed) and keeps T3 Code's data identifiers: the `~/.t3` home, the `t3code-v2` profile, the `t3code` URL scheme, and the `t3` command. Identity lives in Halo-owned `apps/desktop/src/haloDesktopIdentity.halo.ts`, `scripts/lib/halo-desktop-build.ts`, and `apps/desktop/resources/halo/`. Inside the app, `haloProductName` renames "T3 Code" to "Halo" without editing upstream catalogs: English is derived at build time (`apps/web/vite/haloEnglishWording.halo.ts`) and other locales as they load; T3's own services (T3 Connect, T3 Chat) keep their names. Releases are Apple silicon only and come from `scripts/halo-desktop-release.ts`: each T3 Code release ships under its own version, and an early Halo release is `<next patch>-halo.<n>` so the next T3 Code release still supersedes it. Builds cut from `origin/main` (carrying any upstream `main` migrations merged past the latest stable tag), so switching back to official T3 Code on `~/.t3` may require T3 Code Nightly until the next official stable catches up.
- Define Halo Actions in `.github/workflows/`. The inherited T3 Code workflow files in `.github/upstream-workflows/` are inactive test fixtures. Run native mobile CI for iOS only.
- Match verification to the risk of the change—do not over-test simple or routine edits. Run targeted tests where necessary (`vp test run <files>`, adding `-t "<name>"` for large files; use the repo's `./node_modules/.bin/vp` when running inside a package subdirectory so Vitest doesn't load a second global `vite-plus` instance) and package-level `vp run typecheck` (`effect-tsgo tsrs --noEmit`) only when types or signatures change non-trivially. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Skip `vp run check:changed` on simple or routine changes—the pre-commit hook already runs format, lint, and knip, and CI owns the full suite. Reserve `vp run check:changed <base-ref>` for larger, cross-package, or higher-risk changes, or when asked. **Do not run repo-wide checks** (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless asked.
- Follow [15_testing.md](docs/internals/15_testing.md) for what to test (and what to skip—no new tests for simple wiring, static props, or routine UI tweaks), bug-fix proof, draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).

## Evals

`evals/` checks how real models behave with T3 Code's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before changing that text, read [evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add a case that fails before the fix.

## Pull requests

- For ordinary Halo changes, run focused checks locally and use the ColumbusLabs account to push to the default branch when the developer authorizes delivery. If the developer asks for a PR, open it ready for review. Halo's hosted CI is reserved for upstream integration.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. End with the model and harness that did the work.
- For Halo UI changes, attach before/after images and a short recording of motion or timing when available. Open the requested PR if evidence is missing and record what still needs verification in its body. Upload evidence to GitHub and keep PR-only assets out of the repository.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can drift will drift; types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation details or contributor tooling. Focus on what a feature does, how to start, and anything unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server instructions in `docs/user/`.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary material outside the worktree).
- Track active maintainer work in its GitHub issue or project item; external proposals belong in Ideas discussions. A merged PR is the implementation record.

## Where code lives

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client that will supersede it; `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/HEAD:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| T3 Connect & relay                         | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |
| Client parity across web and mobile        | [18_client-parity.md](docs/internals/18_client-parity.md)                                                                                                                                         |

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
