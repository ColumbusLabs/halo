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
  /** Subscribes only to transitions affecting `prefix` (exact key or `<prefix>:*` descendants). */
  readonly subscribeKey: (prefix: string, listener: () => void) => () => void;
}

export function createRevealActivityStore(): RevealActivityStore {
  const active = new Map<string, number>();
  const anyListeners = new Set<() => void>();
  const keyListeners = new Map<string, Set<() => void>>();

  const notifyForKey = (key: string) => {
    for (const listener of anyListeners) listener();
    const exact = keyListeners.get(key);
    if (exact !== undefined) {
      for (const listener of exact) listener();
    }
    // Walk ":" prefix boundaries (e.g. "env:thread:msg" -> "env", "env:thread") so
    // thread-level subscribers like HaloLiveTurnRow wake in O(segments) instead of O(all rows).
    let colon = key.indexOf(":");
    while (colon !== -1) {
      const prefix = key.slice(0, colon);
      const listeners = keyListeners.get(prefix);
      if (listeners !== undefined) {
        for (const listener of listeners) listener();
      }
      colon = key.indexOf(":", colon + 1);
    }
  };

  return {
    start: (key) => {
      active.set(key, (active.get(key) ?? 0) + 1);
      notifyForKey(key);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        const count = (active.get(key) ?? 1) - 1;
        if (count > 0) active.set(key, count);
        else active.delete(key);
        notifyForKey(key);
      };
    },
    isSettled: (prefix) => {
      if (active.size === 0) return true;
      if (active.has(prefix)) return false;
      const prefixWithColon = `${prefix}:`;
      for (const key of active.keys()) {
        if (key.startsWith(prefixWithColon)) return false;
      }
      return true;
    },
    isAnyActive: () => active.size > 0,
    subscribe: (listener) => {
      anyListeners.add(listener);
      return () => anyListeners.delete(listener);
    },
    subscribeKey: (prefix, listener) => {
      let set = keyListeners.get(prefix);
      if (set === undefined) {
        set = new Set();
        keyListeners.set(prefix, set);
      }
      set.add(listener);
      return () => {
        const current = keyListeners.get(prefix);
        if (current === undefined) return;
        current.delete(listener);
        if (current.size === 0) keyListeners.delete(prefix);
      };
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
  const subscribe = (listener: () => void) => store.subscribeKey(revealKey, listener);
  const read = () => store.isSettled(revealKey);
  const settled = useSyncExternalStore(subscribe, read, read);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  // A leaf mounting in the same commit registers in its layout effect, before this hook subscribes;
  // re-reading here keeps that change from waiting until after the first paint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- catches reveal registrations made earlier in this commit
  useLayoutEffect(() => {
    if (store.isSettled(revealKey) !== settled) rerender();
  }, [revealKey, settled, store]);
  return settled;
}

/** True while any reveal under `prefix` is actively streaming or rolling text in. */
export function useHaloRevealActive(prefix: string): boolean {
  return !useHaloRevealSettled(prefix);
}
