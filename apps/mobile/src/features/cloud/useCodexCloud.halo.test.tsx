import { EnvironmentId, type CodexCloudSendInput } from "@t3tools/contracts";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCodexCloud } from "./useCodexCloud.halo";

const { send } = vi.hoisted(() => ({
  send: vi.fn<(request: { input: CodexCloudSendInput }) => Promise<unknown>>(),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("../../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const { Layer } = await import("effect");
  return { connectionAtomRuntime: Atom.runtime(Layer.empty) };
});
vi.mock("../../lib/appState", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/uuid", () => {
  let next = 0;
  return { uuidv4: () => `command-${++next}` };
});
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({ haloCodexCloud: true }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => send }));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [
    { environmentId: "host", isEnabled: true, connectionState: "connected" },
  ],
}));

it("coalesces double taps and reuses a lost Cloud receipt only for an unchanged retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = EnvironmentId.make("host");
  const request = Promise.withResolvers<unknown>();
  const accepted = AsyncResult.success({ id: "session" });
  const dropped = AsyncResult.failure(Cause.interrupt());
  send
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("  "))))
    .mockResolvedValueOnce(accepted);
  let submit!: ReturnType<typeof useCodexCloud>["submit"];
  function Probe() {
    const actions = useCodexCloud(host);
    submit = actions.submit;
    return <span>{actions.error}</span>;
  }
  const input = { text: "Continue", target: { type: "existing", id: "session" } } as const;
  try {
    act(() => root.render(<Probe />));
    await act(async () => {
      const first = submit(input);
      const second = submit(input);
      expect(send).toHaveBeenCalledTimes(1);
      request.resolve(dropped);
      await Promise.all([first, second]);
    });
    expect(container.textContent).toBe("The connection dropped before this finished.");
    await act(async () => {
      await submit(input);
      await submit(input);
    });
    expect(container.textContent).toBe("The environment request failed.");
    await act(async () => {
      await submit({ ...input, text: "Instead, finish" });
    });
    expect(container.textContent).toBe("");
    const [first, retry, repeat, edited] = send.mock.calls.map(([{ input }]) => input.commandId);
    expect(send).toHaveBeenCalledTimes(4);
    expect(retry).toBe(first);
    expect(repeat).not.toBe(first);
    expect(edited).not.toBe(repeat);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
