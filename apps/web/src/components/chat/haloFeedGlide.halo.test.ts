import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { attachHaloFeedGlide } from "./haloFeedGlide.halo";
import { createRevealActivityStore } from "./haloRevealActivity.halo";

type Listener = (event: unknown) => void;

function createMockEmitter() {
  const listeners = new Map<string, Set<Listener>>();
  const keyOf = (type: string, options?: boolean | AddEventListenerOptions) =>
    `${type}:${typeof options === "boolean" ? options : Boolean(options?.capture)}`;
  return {
    addEventListener(
      type: string,
      listener: Listener,
      options?: boolean | AddEventListenerOptions,
    ) {
      const key = keyOf(type, options);
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
    },
    removeEventListener(
      type: string,
      listener: Listener,
      options?: boolean | EventListenerOptions,
    ) {
      const key = keyOf(type, options);
      const set = listeners.get(key);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) listeners.delete(key);
    },
    dispatch(type: string, event: unknown = {}, capture = false) {
      const set = listeners.get(`${type}:${capture}`);
      if (!set) return 0;
      let calls = 0;
      const snapshot = Array.from(set);
      for (const listener of snapshot) {
        calls += 1;
        listener(event);
      }
      return calls;
    },
    listenerCount(type: string, capture = false) {
      return listeners.get(`${type}:${capture}`)?.size ?? 0;
    },
    totalListeners() {
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };
}

function createGlideHarness() {
  if (typeof globalThis.HTMLElement === "undefined") {
    (globalThis as Record<string, unknown>).HTMLElement = function MockHTMLElement() {};
  }
  const content = Object.create(globalThis.HTMLElement.prototype) as HTMLElement;
  Object.defineProperty(content, "style", {
    value: { transform: "" },
    writable: true,
    configurable: true,
  });

  const winEmitter = createMockEmitter();
  const scrollEmitter = createMockEmitter();

  let scrollTop = 798;
  let scrollHeight = 1000;
  let scrollHeightReads = 0;
  let nextRaf = 1;

  const win = {
    ...winEmitter,
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    requestAnimationFrame: () => nextRaf++,
    cancelAnimationFrame: () => {},
    performance,
  };

  const scrollNode = {
    ...scrollEmitter,
    ownerDocument: { defaultView: win },
    firstElementChild: content,
    clientHeight: 200,
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      scrollTop = value;
    },
    get scrollHeight() {
      scrollHeightReads += 1;
      return scrollHeight;
    },
    set scrollHeight(value: number) {
      scrollHeight = value;
    },
  };

  return {
    win,
    scrollNode,
    content,
    getScrollHeightReads: () => scrollHeightReads,
    resetScrollHeightReads: () => {
      scrollHeightReads = 0;
    },
    setScroll: (nextTop: number, nextHeight?: number) => {
      scrollTop = nextTop;
      if (nextHeight !== undefined) scrollHeight = nextHeight;
    },
  };
}

describe("haloFeedGlide scroll & window listener optimization", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads zero scrollHeight during idle scrolling and seeds baseline once on arming", () => {
    const harness = createGlideHarness();
    const activity = createRevealActivityStore();
    const detach = attachHaloFeedGlide(harness.scrollNode as unknown as HTMLElement, activity);

    // Disarmed scrolling must never force synchronous scrollHeight reads.
    for (let offset = 0; offset < 50; offset += 1) {
      harness.setScroll(offset);
      harness.scrollNode.dispatch("scroll");
    }
    expect(harness.getScrollHeightReads()).toBe(0);
    expect(harness.win.listenerCount("pointermove", true)).toBe(0);
    expect(harness.win.listenerCount("blur", false)).toBe(0);

    // Position near bottom while disarmed, then arm: syncArmed captures baseline once.
    harness.setScroll(798, 1000);
    const stopReveal = activity.start("thread-1:msg-1");
    expect(harness.getScrollHeightReads()).toBe(1);

    // First live growth glides smoothly from the seeded baseline.
    harness.setScroll(838, 1040);
    harness.scrollNode.dispatch("scroll");
    expect(harness.content.style.transform).toBe("translate3d(0, 40.00px, 0)");

    stopReveal();
    detach();
  });

  it("skips scrollHeight during user wheel/drag and re-baselines cleanly once interaction settles", () => {
    vi.useFakeTimers();
    const harness = createGlideHarness();
    const activity = createRevealActivityStore();
    const stopReveal = activity.start("thread-2:msg-1");
    const detach = attachHaloFeedGlide(harness.scrollNode as unknown as HTMLElement, activity);

    // Prime baseline near bottom.
    harness.setScroll(798, 1000);
    harness.scrollNode.dispatch("scroll");
    harness.resetScrollHeightReads();

    // Pointer drag attaches window listeners dynamically and suppresses scrollHeight reads.
    harness.scrollNode.dispatch("pointerdown", { pointerId: 1, pointerType: "mouse", buttons: 1 });
    expect(harness.win.listenerCount("pointermove", true)).toBe(1);
    expect(harness.win.listenerCount("pointerup", true)).toBe(1);
    expect(harness.win.listenerCount("blur", false)).toBe(1);

    vi.advanceTimersByTime(250);
    harness.setScroll(838, 1040);
    harness.scrollNode.dispatch("scroll");
    expect(harness.getScrollHeightReads()).toBe(0);
    expect(harness.content.style.transform).toBe("");

    // Releasing detaches window listeners immediately.
    harness.win.dispatch("pointerup", { pointerId: 1, pointerType: "mouse", buttons: 0 }, true);
    expect(harness.win.listenerCount("pointermove", true)).toBe(0);
    expect(harness.win.listenerCount("pointerup", true)).toBe(0);
    expect(harness.win.listenerCount("blur", false)).toBe(0);

    // After cooldown expires, baseline is captured once and next live growth glides.
    vi.advanceTimersByTime(200);
    expect(harness.getScrollHeightReads()).toBe(1);

    harness.setScroll(878, 1080);
    harness.scrollNode.dispatch("scroll");
    expect(harness.content.style.transform).toBe("translate3d(0, 40.00px, 0)");

    stopReveal();
    detach();
  });

  it("cleans up dynamic window pointer and touch listeners on blur and unmount with zero leaks", () => {
    const harness = createGlideHarness();
    const activity = createRevealActivityStore();
    const detach = attachHaloFeedGlide(harness.scrollNode as unknown as HTMLElement, activity);

    harness.scrollNode.dispatch("pointerdown", { pointerId: 3, pointerType: "mouse", buttons: 1 });
    harness.scrollNode.dispatch("touchstart", { touches: [{}] });
    expect(harness.win.listenerCount("pointermove", true)).toBe(1);
    expect(harness.win.listenerCount("touchend", true)).toBe(1);
    expect(harness.win.listenerCount("blur", false)).toBe(1);

    harness.win.dispatch("blur", {}, false);
    expect(harness.win.totalListeners()).toBe(0);

    // Also verify unmount mid-drag leaves zero listeners on window or scrollNode.
    harness.scrollNode.dispatch("pointerdown", { pointerId: 4, pointerType: "mouse", buttons: 1 });
    harness.scrollNode.dispatch("touchstart", { touches: [{}] });
    detach();
    expect(harness.win.totalListeners()).toBe(0);
    expect(harness.scrollNode.totalListeners()).toBe(0);
  });
});
