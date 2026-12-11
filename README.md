<h1 align="center">Halo</h1>

<p align="center">A desktop app and mobile remote for your coding agents, by Columbus Labs.</p>

> [!IMPORTANT]
> **Halo is an unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code.**
> It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. "T3 Code" and "T3 Connect"
> are trademarks of T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md).

## What this is

Halo is a customized build of the T3 Code mobile app (`apps/mobile`) and desktop app
(`apps/desktop`). Halo desktop replaces the official desktop app on a Mac: it keeps T3 Code's data
in `~/.t3`, so threads, settings, and paired phones carry over, and it runs Halo's server for the
mobile app. The mobile app also connects to the official T3 Code desktop app or `t3` server.
Halo connects directly over your network or Tailscale; neither Halo app includes T3 Connect.

## Staying in sync with upstream

- Halo's default branch carries the mobile and desktop app changes, mostly inside `apps/mobile`
  and Halo-owned `*.halo.*` files.
- The daily upstream sync merges T3 Code changes into Halo's default branch after Halo CI passes.
- Halo desktop ships from `main` once the sync has merged a T3 Code release. Run
  `node scripts/halo-desktop-release.ts --check` to see what would ship and drop `--check` to
  publish it; `--now` releases Halo changes before the next T3 Code release. Because builds track
  upstream `main` against the shared `~/.t3` database, switching back to official T3 Code may
  require T3 Code Nightly until the next official stable release catches up.

## Building

See [apps/mobile/README.md](./apps/mobile/README.md). Halo uses bundle ID `com.columbuslabs.halo`
(`.dev` / `.preview` for the other variants) and installs alongside the official app.

Halo desktop is built for Apple silicon Macs with bundle ID `com.columbuslabs.halo.desktop`. It is
signed with Columbus Labs' Developer ID, notarized with the App Store Connect key in `.env.local`,
and updates itself from this repository's GitHub releases.

## License

Source code is MIT licensed, inherited from upstream ([LICENSE](./LICENSE)). The license does not
cover T3 Tools, Inc. trademarks or branding.
