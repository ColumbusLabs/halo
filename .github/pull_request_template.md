<!--
For Halo PRs, follow AGENTS.md. If requested, open the PR ready for review and
record missing verification or evidence in the body.
For upstream T3 Code PRs, read CONTRIBUTING.md. Upstream's contribution rules also
apply to drafts.
Use a conventional commit title in plain language, such as "fix(web): new threads no longer spike CPU".
-->

## Problem

<!-- Explain the problem in a sentence or two. Include expected behavior and
reproduction steps or environment where relevant. -->

## Change

<!-- Explain how this fixes the problem. If it spans components or clients,
explain why those changes are needed for the same fix. Split independent fixes.
If anything now waits, restarts or changes by default, say that first, with numbers. -->

## Surfaces

<!-- For each client line, say "done", or name the feature left out and the reason in
docs/internals/18_client-parity.md that applies ("Electron pop-out", "mobile has no MCP settings page").
The client-runtime and agents lines may say why none was needed ("rendering only", "no new capability").
A follow-up, "deferred", "separate PR" or "N/A" is not a reason: every client ships in this PR.
Delete this section only when the PR touches no client, contract or user-triggered capability. -->

- Web / desktop:
- Mobile (`apps/mobile`):
- Nitro (`apps/mobile-nitro`, the future mobile client):
- Shared logic in `client-runtime`:
- Agents (MCP tool):

## Scope

<!-- Link related issues or the maintainer request when available. For upstream
T3 Code PRs, follow the contribution eligibility rules in CONTRIBUTING.md. -->

## Verification

<!-- Describe the focused tests or manual checks you ran and the observed results
for the changed behavior. Ephemeral repro output or before/after captures satisfy
verification when a narrow fix does not warrant a permanent CI test ("Tests kept: none"
is fine). State anything you could not check. "Tests pass" alone is insufficient;
broad repo-wide checks are not required.

Attach before/after screenshots and a short recording for motion or timing when
available for Halo. For upstream T3 Code, include the UI evidence required by
CONTRIBUTING.md. Upload evidence to GitHub and embed or link it here. Keep PR-only
assets out of the repository. -->

<!-- If you used an agent, end with the model and harness that did the work. -->
