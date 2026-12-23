import { RegistryContext } from "@effect/atom-react";
import * as Stream from "effect/Stream";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useEnvironmentQuery } from "../../state/query";
import { liveCheckoutStatus } from "./liveCheckoutStatus.halo";
import { threadCommitPush } from "./threadCommitPush.halo";

const dirty = {
  isRepo: true,
  refName: "feat/ui",
  hasPrimaryRemote: true,
  hasUpstream: true,
  isDefaultRef: false,
  behindCount: 0,
  aheadCount: 0,
  hasWorkingTreeChanges: true,
};

function Offer<E>({
  atom,
}: {
  readonly atom: Atom.Atom<AsyncResult.AsyncResult<typeof dirty, E>>;
}) {
  const status = liveCheckoutStatus(useEnvironmentQuery(atom));
  return (
    threadCommitPush({
      status,
      completedAt: "2026-12-19T16:00:00Z",
      busy: false,
      canWrite: true,
    })?.action ?? "hidden"
  );
}

it.each([
  ["offers the commit while the status subscription stays open", Stream.never, "commit_push"],
  ["hides the commit once the status subscription fails", Stream.fail("offline"), "hidden"],
])("%s", async (_, rest, expected) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const view = createRoot(container);
  const atom = Atom.make(Stream.concat(Stream.make(dirty), rest));
  try {
    await act(async () => {
      view.render(
        <RegistryContext.Provider value={registry}>
          <Offer atom={atom} />
        </RegistryContext.Provider>,
      );
    });
    expect(container.textContent).toBe(expected);
  } finally {
    act(() => view.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  }
});
