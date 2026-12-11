import "~/index.css";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => state.refresh) as never,
}));

import { render } from "../../../test/render";
import { HaloThreadUsageCard } from "./HaloThreadUsageCard.halo";
import { HALO_USAGE_AUTO_REFRESH_MS } from "./haloThreadUsageRefresh.halo";

function setup() {
  window.localStorage.clear();
  state.refresh.mockReset();
}

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const MINUTE = 60_000;
const NOW = Date.UTC(2026, 6, 1, 12);
vi.setSystemTime(NOW);
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ahead = (ms: number) => new Date(NOW + ms).toISOString();

function provider(checkedAt: string): ServerProvider {
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 28,
          windowDurationMins: 300,
          resetsAt: ahead(150 * MINUTE),
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 92,
          windowDurationMins: 10_080,
          resetsAt: ahead(5_000 * MINUTE),
        },
      ],
    },
  };
}

function card(density: "full" | "compact" | "essential", checkedAt = ago(2 * MINUTE)) {
  return (
    <HaloThreadUsageCard
      environmentId={EnvironmentId.make("usage-card")}
      density={density}
      usage={{
        providerInstanceId: instanceId,
        model: null,
        providers: [provider(checkedAt)],
        sources: [],
        contextWindow: null,
      }}
    />
  );
}

it("fills in the ring, each window and its pace", async () => {
  setup();
  await using screen = await render(card("full"));

  await expect.element(page.getByRole("img", { name: "Session: 72% left" })).toBeVisible();
  await expect.element(screen.getByText("Claude Code", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/^Updated /)).toBeVisible();
  await expect.element(screen.getByText("72% left")).toBeVisible();
  await expect.element(screen.getByText("8% left")).toBeVisible();
  await expect.element(screen.getByLabelText(/% in reserve$/)).toBeVisible();
  await expect.element(screen.getByLabelText(/% deficit$/)).toBeVisible();
  await expect.element(screen.getByLabelText(/^Resets in /).first()).toBeVisible();
  await expect.element(screen.getByText(/^\+\d+%$/)).toBeVisible();
  await expect.element(screen.getByText(/^−\d+%$/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Usage" }))
    .toHaveAttribute("href", "/usage");
  await expect
    .element(screen.getByRole("link", { name: /Claude Code/ }))
    .toHaveAttribute("href", "/usage");
  expect(state.refresh).not.toHaveBeenCalled();
});

it("renders each usage window on a single text line above its bar", async () => {
  setup();
  await using screen = await render(card("full"));

  const windows = Array.from(screen.container.querySelectorAll("[data-halo-usage-window]"));
  expect(windows).toHaveLength(2);
  for (const row of windows) {
    expect(row.children).toHaveLength(2);
  }
});

it.each([
  { density: "full" as const },
  { density: "compact" as const },
  { density: "essential" as const },
])("keeps all windows visible when density is $density", async ({ density }) => {
  setup();
  await using screen = await render(card(density));

  await expect.element(page.getByRole("img", { name: "Session: 72% left" })).toBeVisible();
  expect(screen.container.querySelectorAll("[data-halo-usage-window]")).toHaveLength(2);
});

it("asks for a fresh reading instead of pacing an old one", async () => {
  setup();
  state.refresh.mockResolvedValue(undefined);
  await using screen = await render(card("full", ago(60 * MINUTE)));

  await expect.element(screen.getByText("72% left")).toBeVisible();
  expect(screen.container.querySelector("[data-halo-usage-pace]")).toBeNull();
  await vi.waitFor(() =>
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId: "usage-card",
      input: { limitsOnly: true, fresh: false },
    }),
  );
});

it("draws a card for every connected provider", async () => {
  setup();
  const codex: ServerProvider = {
    ...provider(ago(2 * MINUTE)),
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
  };
  await using screen = await render(
    <HaloThreadUsageCard
      environmentId={EnvironmentId.make("usage-card")}
      density="full"
      usage={{
        providerInstanceId: instanceId,
        model: null,
        providers: [codex, provider(ago(2 * MINUTE))],
        sources: [],
        contextWindow: null,
      }}
    />,
  );

  await expect.element(screen.getByText("Claude Code", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();
});

it("keeps the thread's unreadable limits beside the other providers' cards", async () => {
  setup();
  const codex: ServerProvider = {
    ...provider(ago(2 * MINUTE)),
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
  };
  const claude = provider(ago(2 * MINUTE));
  await using screen = await render(
    <HaloThreadUsageCard
      environmentId={EnvironmentId.make("usage-card")}
      density="full"
      usage={{
        providerInstanceId: instanceId,
        model: null,
        providers: [
          codex,
          {
            ...claude,
            usageLimits: { ...claude.usageLimits!, unavailable: { reason: "probeFailed" } },
          },
        ],
        sources: [],
        contextWindow: null,
      }}
    />,
  );

  await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Unavailable", { exact: true })).toBeVisible();
});

it("customizes 5-hour visibility, individual windows, provider order, and resets to defaults", async () => {
  setup();
  const codex: ServerProvider = {
    ...provider(ago(2 * MINUTE)),
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
  };
  await using screen = await render(
    <HaloThreadUsageCard
      environmentId={EnvironmentId.make("usage-card")}
      density="full"
      usage={{
        providerInstanceId: instanceId,
        model: null,
        providers: [codex, provider(ago(2 * MINUTE))],
        sources: [],
        contextWindow: null,
      }}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Customize limits" }));
  await expect.element(page.getByRole("switch", { name: "Show 5-hour limits" })).toBeVisible();

  // Hide 5-hour limits across providers: Session disappears while Weekly stays visible.
  await userEvent.click(page.getByRole("switch", { name: "Show 5-hour limits" }));
  await expect.element(screen.getByText("72% left").first()).not.toBeInTheDocument();
  await expect.element(screen.getByText("8% left").first()).toBeVisible();

  // Hide an individual Weekly window, then restore it.
  await userEvent.click(page.getByRole("switch", { name: "Claude Code: Weekly" }));
  await expect.element(screen.getByRole("link", { name: /Claude Code/ })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("switch", { name: "Claude Code: Weekly" }));
  await expect.element(screen.getByRole("link", { name: /Claude Code/ })).toBeVisible();

  // Reorder Codex ahead of Claude Code.
  await userEvent.click(page.getByRole("button", { name: "Move Codex up" }));
  await vi.waitFor(() => {
    const headings = Array.from(screen.container.querySelectorAll("section a span.truncate")).map(
      (el) => el.textContent,
    );
    expect(headings).toEqual(["Codex", "Claude Code"]);
  });

  // Reset to defaults restores Claude Code first and brings Session back.
  await userEvent.click(page.getByRole("button", { name: "Reset to defaults" }));
  await expect.element(screen.getByText("72% left").first()).toBeVisible();
  await vi.waitFor(() => {
    const headings = Array.from(screen.container.querySelectorAll("section a span.truncate")).map(
      (el) => el.textContent,
    );
    expect(headings).toEqual(["Claude Code", "Codex"]);
  });
});

it("still renders the Usage link when no provider reports limits", async () => {
  setup();
  await using screen = await render(
    <HaloThreadUsageCard
      environmentId={EnvironmentId.make("usage-card")}
      density="full"
      usage={{
        providerInstanceId: instanceId,
        model: null,
        providers: [],
        sources: [],
        contextWindow: null,
      }}
    />,
  );

  await expect
    .element(screen.getByRole("link", { name: "Usage" }))
    .toHaveAttribute("href", "/usage");
  await expect
    .element(screen.getByRole("button", { name: "Customize limits" }))
    .not.toBeInTheDocument();
});

it("reads every provider's limits fresh when Refresh usage is pressed", async () => {
  setup();
  state.refresh.mockResolvedValue(undefined);
  await using screen = await render(card("full"));

  await userEvent.click(screen.getByRole("button", { name: "Refresh usage" }));
  await vi.waitFor(() =>
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId: "usage-card",
      input: { limitsOnly: true, fresh: true },
    }),
  );
});

it("reads limits fresh again every 4 minutes while the card is shown", async () => {
  setup();
  state.refresh.mockResolvedValue(undefined);
  const setIntervalSpy = vi.spyOn(window, "setInterval");
  try {
    await using screen = await render(card("full"));
    await expect.element(screen.getByText("72% left")).toBeVisible();

    const tick = setIntervalSpy.mock.calls.find(
      ([, delay]) => delay === HALO_USAGE_AUTO_REFRESH_MS,
    )?.[0];
    expect(tick).toBeTypeOf("function");
    expect(state.refresh).not.toHaveBeenCalled();
    (tick as () => void)();
    await vi.waitFor(() =>
      expect(state.refresh).toHaveBeenCalledWith({
        environmentId: "usage-card",
        input: { limitsOnly: true, fresh: true },
      }),
    );
  } finally {
    setIntervalSpy.mockRestore();
  }
});
