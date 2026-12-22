import { createContext, use, useState } from "react";

/** False while a page covers the iPhone chat list, which stays mounted beneath it. */
export const HaloChatListOnScreenContext = createContext(true);

export function useHaloChatListOnScreen(active: boolean): boolean {
  return use(HaloChatListOnScreenContext) && active;
}

/** The value last seen while visible, so changes don't re-render a covered subtree. */
export function useHeldWhileHidden<A>(value: A, visible: boolean): A {
  const [held, setHeld] = useState(value);
  if (visible && !Object.is(held, value)) setHeld(() => value);
  return visible ? value : held;
}
