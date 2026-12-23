import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { HaloModelPreset } from "@t3tools/contracts/haloModelPresets.halo";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ModelPreset } from "../../lib/modelPresets";

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  connected: vi.fn<() => boolean>(),
  generation: vi.fn<() => number>(),
  canWrite: vi.fn<() => boolean>(),
  write: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: mocks.config }));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: { stateAtom: () => ({}) } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: mocks.connected()
      ? { phase: "connected", generation: mocks.generation() }
      : { phase: "offline" },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => mocks.canWrite() }));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
    saveMobilePreferences: {},
  };
});
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    updateSettings: {},
    configValueAtom: () => "config-atom",
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.write }));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: vi.fn(), set: vi.fn() },
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../i18n/messages", () => ({ m: (value: unknown) => value }));

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import {
  presetsForServer,
  resolveEnvironmentModelPresets,
  useEnvironmentModelPresets,
} from "./environmentModelPresets.halo";

const environmentId = EnvironmentId.make("one");
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };
const local: ReadonlyArray<ModelPreset> = [
  { id: "phone", environmentId, selection, isDefault: true },
  { id: "elsewhere", environmentId: EnvironmentId.make("two"), selection },
];
const shared: HaloModelPreset = { id: "shared", selection };

describe("resolveEnvironmentModelPresets", () => {
  it("takes the environment's list over the phone's", () => {
    expect(resolveEnvironmentModelPresets([shared], local, environmentId)).toEqual([
      { ...shared, environmentId },
    ]);
  });

  it("treats an empty environment list as saved", () => {
    expect(resolveEnvironmentModelPresets([], local, environmentId)).toEqual([]);
  });

  it("falls back to this phone's presets for the environment until one is saved", () => {
    expect(resolveEnvironmentModelPresets(null, local, environmentId)).toEqual([local[0]]);
    expect(resolveEnvironmentModelPresets(undefined, undefined, environmentId)).toEqual([]);
  });

  it("sends the server presets without the phone's environment id", () => {
    expect(presetsForServer([local[0]!])).toEqual([{ id: "phone", selection, isDefault: true }]);
  });
});

describe("useEnvironmentModelPresets", () => {
  let registry: AtomRegistry.AtomRegistry;
  let root: ReturnType<typeof createRoot>;
  let latest: ReturnType<typeof useEnvironmentModelPresets>;

  const render = async (id: EnvironmentId) => {
    function Probe() {
      latest = useEnvironmentModelPresets(id);
      return null;
    }
    await act(async () => {
      root.render(
        createElement(RegistryContext.Provider, { value: registry }, createElement(Probe)),
      );
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    registry = AtomRegistry.make();
    root = createRoot(document.createElement("div"));
    registry.set(
      mobilePreferencesAtom as unknown as Atom.Writable<unknown, unknown>,
      AsyncResult.success({ modelPresets: local }),
    );
    vi.mocked(appAtomRegistry.get).mockImplementation((atom) =>
      (atom as unknown) === "config-atom" ? mocks.config() : registry.get(atom),
    );
    vi.mocked(appAtomRegistry.set).mockImplementation((atom, value) => registry.set(atom, value));
    mocks.write.mockReset().mockResolvedValue({ _tag: "Success", value: { haloModelPresets: [] } });
    mocks.connected.mockReturnValue(true);
    mocks.generation.mockReturnValue(1);
    mocks.canWrite.mockReturnValue(true);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  });

  const config = (haloModelPresets: ReadonlyArray<HaloModelPreset> | null) => {
    mocks.config.mockReturnValue({ settings: { haloModelPresets } });
  };

  it("offers the phone's presets to an environment with none, once per connection", async () => {
    const id = EnvironmentId.make("one");
    config(null);

    await render(id);
    await render(id);

    expect(latest.presets).toEqual([local[0]]);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    // The server keeps a list another device saved first; this one lands only while none is.
    expect(mocks.write).toHaveBeenCalledWith({
      environmentId: id,
      input: {
        patch: { migrateHaloModelPresets: [{ id: "phone", selection, isDefault: true }] },
      },
    });

    // An older server drops the offer; the next connection tries again.
    mocks.generation.mockReturnValue(2);
    await render(id);
    expect(mocks.write).toHaveBeenCalledTimes(2);
  });

  it("does not offer presets without permission to change settings", async () => {
    config(null);
    mocks.canWrite.mockReturnValue(false);

    await render(EnvironmentId.make("three"));

    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("leaves an environment's saved list alone, even an empty one", async () => {
    config([]);

    await render(EnvironmentId.make("two"));

    expect(latest.presets).toEqual([]);
    expect(latest.synced).toBe(true);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("does not migrate from a cached config while offline", async () => {
    config(null);
    mocks.connected.mockReturnValue(false);

    await render(EnvironmentId.make("two"));

    expect(latest.presets).toEqual([local[1]]);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("sends atomic preset changes and reconciles with the server-acknowledged list", async () => {
    const id = EnvironmentId.make("synced-env");
    config([shared]);
    const desktopAdded: HaloModelPreset = { id: "desktop", selection };
    const renamedShared: HaloModelPreset = { id: "shared", selection, label: "Renamed" };
    mocks.write.mockResolvedValueOnce({
      _tag: "Success",
      value: { haloModelPresets: [renamedShared, desktopAdded] },
    });

    await render(id);
    await act(async () => {
      await latest.update({ op: "update", id: "shared", label: "Renamed" });
    });

    expect(mocks.write).toHaveBeenCalledWith({
      environmentId: id,
      input: {
        patch: {
          haloModelPresetChange: { op: "update", id: "shared", label: "Renamed" },
        },
      },
    });
    expect(latest.presets).toEqual([
      { ...renamedShared, environmentId: id },
      { ...desktopAdded, environmentId: id },
    ]);
  });
});
