import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    updateProvider: vi.fn(),
    refreshProviders: vi.fn(),
    readableEnvironments: new Set<EnvironmentId>(),
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-spinner="true" />,
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  View: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <div role={accessibilityRole}>{children}</div>
  ),
}));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: ({ provider }: { provider: string }) => <span data-provider-icon={provider} />,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-spinner="true" />,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children?: ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: ({
    label,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    label?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel ?? label}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({
    label,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      disabled={disabled || loading}
      data-loading={loading ? "true" : undefined}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>
      {title ? <h2>{title}</h2> : null}
      {children}
    </section>
  ),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentsWithScope: () => mocks.readableEnvironments,
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    updateProvider: { label: "updateProvider" },
    refreshProviders: { label: "refreshProviders" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { label?: string }) =>
    command.label === "updateProvider" ? mocks.updateProvider : mocks.refreshProviders,
}));

import { HaloProviderUpdatesSection } from "./HaloProviderUpdatesSection.halo";
import type { SettingsTarget } from "./settings-environment-filter";

function makeTarget(id = "local", label = "Mac"): SettingsTarget {
  return {
    environmentId: EnvironmentId.make(id),
    label,
    connection: { phase: "connected", error: null, traceId: null },
    entry: {},
    refusedRouteIds: [],
    serverConfig: {
      environment: {
        environmentId: EnvironmentId.make(id),
        label,
        capabilities: {},
      },
      auth: {},
      settings: DEFAULT_SERVER_SETTINGS,
      issues: [],
    },
  } as unknown as SettingsTarget;
}

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "driver" | "instanceId"> & {
    readonly driver?: string;
    readonly instanceId?: string;
  } = {},
): ServerProvider {
  const { driver: driverInput, instanceId: instanceIdInput, ...rest } = overrides;
  const driver = ProviderDriverKind.make(driverInput ?? "claudeAgent");
  const instanceId = ProviderInstanceId.make(instanceIdInput ?? driver);
  return {
    instanceId,
    driver,
    displayName: overrides.displayName ?? "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.readableEnvironments = new Set([EnvironmentId.make("local")]);
  mocks.updateProvider.mockReset();
  mocks.updateProvider.mockResolvedValue(AsyncResult.success({ providers: [] }));
  mocks.refreshProviders.mockReset();
  mocks.refreshProviders.mockResolvedValue(AsyncResult.success({ providers: [] }));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("HaloProviderUpdatesSection", () => {
  it("renders installed providers with versions and shows Update without Update all for one pending update", async () => {
    const target = makeTarget();
    const providersByEnvironment = new Map<string, ReadonlyArray<ServerProvider>>([
      [
        target.environmentId,
        [
          makeProvider({
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            displayName: "Claude",
            version: "1.0.0",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              updateCommand: "npm i -g @anthropic-ai/claude-code",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
          makeProvider({
            driver: "codex",
            instanceId: "codex",
            displayName: "Codex",
            version: "2.0.0",
            versionAdvisory: {
              status: "current",
              currentVersion: "2.0.0",
              latestVersion: "2.0.0",
              updateCommand: "npm i -g @openai/codex",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
        ],
      ],
    ]);

    act(() =>
      root.render(
        <HaloProviderUpdatesSection
          targets={[target]}
          providersByEnvironment={providersByEnvironment}
          permittedEnvironments={new Set([target.environmentId])}
        />,
      ),
    );

    expect(container.textContent).toContain("Claude");
    expect(container.textContent).toContain("1.0.0 → 1.1.0");
    expect(container.textContent).toContain("Codex");
    expect(container.textContent).toContain("2.0.0");
    expect(container.querySelector('button[aria-label="Update all"]')).toBeNull();

    const updateButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Update Claude"]',
    )!;
    expect(updateButton).not.toBeNull();
    await act(async () => updateButton.click());

    expect(mocks.updateProvider).toHaveBeenCalledTimes(1);
    expect(mocks.updateProvider).toHaveBeenCalledWith({
      environmentId: target.environmentId,
      input: {
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claudeAgent"),
      },
    });
  });

  it("shows Update all for 2+ pending updates, runs them concurrently, and surfaces partial failure inline", async () => {
    const target = makeTarget();
    const claudePending = Promise.withResolvers<AsyncResult.AsyncResult<unknown, unknown>>();
    const codexPending = Promise.withResolvers<AsyncResult.AsyncResult<unknown, unknown>>();
    mocks.updateProvider
      .mockReturnValueOnce(claudePending.promise)
      .mockReturnValueOnce(codexPending.promise);

    const providersByEnvironment = new Map<string, ReadonlyArray<ServerProvider>>([
      [
        target.environmentId,
        [
          makeProvider({
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            displayName: "Claude",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              updateCommand: "npm i -g @anthropic-ai/claude-code",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
          makeProvider({
            driver: "codex",
            instanceId: "codex",
            displayName: "Codex",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "2.0.0",
              latestVersion: "2.1.0",
              updateCommand: "npm i -g @openai/codex",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
        ],
      ],
    ]);

    act(() =>
      root.render(
        <HaloProviderUpdatesSection
          targets={[target]}
          providersByEnvironment={providersByEnvironment}
          permittedEnvironments={new Set([target.environmentId])}
        />,
      ),
    );

    expect(container.textContent).toContain("2 updates available");
    expect(container.textContent).toContain("Claude, Codex");

    const updateAllButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Update all"]',
    )!;
    expect(updateAllButton).not.toBeNull();

    act(() => updateAllButton.click());
    expect(mocks.updateProvider).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('[data-spinner="true"]')).toHaveLength(2);
    // Update all clears immediately while updates are in flight, and Check for updates waits.
    expect(container.querySelector('button[aria-label="Update all"]')).toBeNull();
    const checkWhileUpdating = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.includes("Check for updates"),
    )!;
    expect(checkWhileUpdating.disabled).toBe(true);

    await act(async () => claudePending.resolve(AsyncResult.success({ providers: [] })));
    // Finished item clears its spinner immediately even while Codex is still in flight.
    expect(container.querySelectorAll('[data-spinner="true"]')).toHaveLength(1);

    await act(async () => codexPending.resolve(AsyncResult.fail(new Error("npm exited 1"))));
    expect(container.querySelectorAll('[data-spinner="true"]')).toHaveLength(0);
    expect(checkWhileUpdating.disabled).toBe(false);
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("npm exited 1");
  });

  it("disables provider update buttons while Check for updates is running", async () => {
    const target = makeTarget();
    const refreshPending = Promise.withResolvers<AsyncResult.AsyncResult<unknown, unknown>>();
    mocks.refreshProviders.mockReturnValueOnce(refreshPending.promise);
    const providersByEnvironment = new Map<string, ReadonlyArray<ServerProvider>>([
      [
        target.environmentId,
        [
          makeProvider({
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            displayName: "Claude",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              updateCommand: "npm i -g @anthropic-ai/claude-code",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
        ],
      ],
    ]);

    act(() =>
      root.render(
        <HaloProviderUpdatesSection
          targets={[target]}
          providersByEnvironment={providersByEnvironment}
          permittedEnvironments={new Set([target.environmentId])}
        />,
      ),
    );

    const checkButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Check for updates"),
    )!;
    act(() => checkButton.click());
    const updateButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Update Claude"]',
    )!;
    expect(updateButton.disabled).toBe(true);

    await act(async () => refreshPending.resolve(AsyncResult.success({ providers: [] })));
    expect(updateButton.disabled).toBe(false);
  });

  it("checks for updates via refreshProviders", async () => {
    const target = makeTarget();
    act(() =>
      root.render(
        <HaloProviderUpdatesSection
          targets={[target]}
          providersByEnvironment={new Map([[target.environmentId, []]])}
          permittedEnvironments={new Set([target.environmentId])}
        />,
      ),
    );

    const checkButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Check for updates"),
    )!;
    expect(checkButton).not.toBeNull();
    await act(async () => checkButton.click());

    expect(mocks.refreshProviders).toHaveBeenCalledWith({
      environmentId: target.environmentId,
      input: { refreshModels: true, reloadSecrets: true },
    });
  });

  it("hides update buttons when environment lacks AuthProvidersManageScope and shows manual-update notice without button", () => {
    const target = makeTarget();
    const providersByEnvironment = new Map<string, ReadonlyArray<ServerProvider>>([
      [
        target.environmentId,
        [
          makeProvider({
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            displayName: "Claude",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              updateCommand: "npm i -g @anthropic-ai/claude-code",
              canUpdate: true,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
          makeProvider({
            driver: "codex",
            instanceId: "codex",
            displayName: "Codex",
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "2.0.0",
              latestVersion: "2.1.0",
              updateCommand: null,
              canUpdate: false,
              checkedAt: "2026-10-25T00:00:00.000Z",
              message: null,
            },
          }),
        ],
      ],
    ]);

    act(() =>
      root.render(
        <HaloProviderUpdatesSection
          targets={[target]}
          providersByEnvironment={providersByEnvironment}
          permittedEnvironments={new Set()}
        />,
      ),
    );

    expect(container.querySelector('button[aria-label="Update Claude"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Update Codex"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Update all"]')).toBeNull();
    expect(container.textContent).toContain("Update this provider on the environment's machine.");
  });
});
