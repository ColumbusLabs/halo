import {
  createContext,
  useContext,
  useLayoutEffect,
  useReducer,
  useSyncExternalStore,
} from "react";

// Which reveal leaves are still streaming or rolling text in. A reply's actions wait for its own
// leaves; the feed glide stays armed only while something here is active; the live working row
// switches to quiet dots-only mode while an assistant reply is actively revealing above it.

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

/** Scopes reveal activity to one mounted timeline feed instead of sharing state globally. */
export const HaloRevealActivityContext = createContext<RevealActivityStore>(haloRevealActivity);

export function useHaloRevealActivityStore(): RevealActivityStore {
  return useContext(HaloRevealActivityContext);
}

/** False while any reveal under `revealKey` is still rolling text in. */
export function useHaloRevealSettled(revealKey: string): boolean {
  const store = useContext(HaloRevealActivityContext);
  const read = () => store.isSettled(revealKey);
  const settled = useSyncExternalStore(store.subscribe, read, read);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  // A leaf mounting in the same commit registers in its layout effect, before this hook subscribes;
  // re-reading here keeps that change from waiting until after the first paint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- catches reveal registrations made earlier in this commit
  useLayoutEffect(() => {
    if (read() !== settled) rerender();
  });
  return settled;
}

/** True while any reveal under `prefix` is actively streaming or rolling text in. */
export function useHaloRevealActive(prefix: string): boolean {
  return !useHaloRevealSettled(prefix);
}
