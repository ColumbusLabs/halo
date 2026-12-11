import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProviderInstanceId, type HaloModelPreset } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ModelPreset } from "../../lib/modelPresets";

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  connected: vi.fn<() => boolean>(),
  write: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: mocks.config }));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({
    presentation: { connection: { phase: mocks.connected() ? "connected" : "offline" } },
  }),
}));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
    saveMobilePreferences: {},
  };
});
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: {}, configValueAtom: () => null },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.write }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: vi.fn() } }));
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
    vi.mocked(appAtomRegistry.get).mockImplementation((atom) => registry.get(atom));
    mocks.write.mockReset().mockResolvedValue({ _tag: "Success" });
    mocks.connected.mockReturnValue(true);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  });

  const config = (haloModelPresets: ReadonlyArray<HaloModelPreset> | null) => {
    mocks.config.mockReturnValue({ settings: { haloModelPresets } });
  };

  it("moves the phone's presets to an environment with none, once", async () => {
    const id = EnvironmentId.make("one");
    config(null);

    await render(id);
    await render(id);

    expect(latest.presets).toEqual([local[0]]);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledWith({
      environmentId: id,
      input: { patch: { haloModelPresets: [{ id: "phone", selection, isDefault: true }] } },
    });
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
});
