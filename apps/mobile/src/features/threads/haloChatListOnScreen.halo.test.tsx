import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useHeldWhileHidden } from "./haloChatListOnScreen.halo";

it("holds the last value while hidden and shows the current one when visible again", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let latest: number | undefined;
  function Probe(props: { readonly value: number; readonly visible: boolean }) {
    const held = useHeldWhileHidden(props.value, props.visible);
    useLayoutEffect(() => {
      latest = held;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (value: number, visible: boolean) =>
    act(() => root.render(<Probe value={value} visible={visible} />));

  show(1, true);
  show(2, true);
  expect(latest).toBe(2);
  show(3, false);
  expect(latest).toBe(2);
  show(4, true);
  expect(latest).toBe(4);
  act(() => root.unmount());
});
