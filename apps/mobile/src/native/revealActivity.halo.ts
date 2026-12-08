import { useLayoutEffect, useReducer, useSyncExternalStore } from "react";

// Which reveal leaves are still rolling text in, and which runs are still working. A reply's
// actions wait for its own leaves; the feed glides only while something here is active.

export interface RevealActivityStore {
  readonly start: (key: string) => () => void;
  readonly isSettled: (prefix: string) => boolean;
  readonly isAnyActive: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createRevealActivityStore(): RevealActivityStore {
  const active = new Map<string, number>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    start: (key) => {
      active.set(key, (active.get(key) ?? 0) + 1);
      notify();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        const count = (active.get(key) ?? 1) - 1;
        if (count > 0) active.set(key, count);
        else active.delete(key);
        notify();
      };
    },
    isSettled: (prefix) => {
      for (const key of active.keys()) {
        if (key === prefix || key.startsWith(`${prefix}:`)) return false;
      }
      return true;
    },
    isAnyActive: () => active.size > 0,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const haloRevealActivity = createRevealActivityStore();

/** False while any reveal under `revealKey` is still rolling text in. */
export function useHaloRevealSettled(revealKey: string): boolean {
  const read = () => haloRevealActivity.isSettled(revealKey);
  const settled = useSyncExternalStore(haloRevealActivity.subscribe, read, read);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  // A leaf mounting in the same commit registers in its layout effect, before this hook subscribes;
  // re-reading here keeps that change from waiting until after the first paint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- catches reveal registrations made earlier in this commit
  useLayoutEffect(() => {
    if (read() !== settled) rerender();
  });
  return settled;
}
