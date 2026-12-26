import { describe, expect, it } from "vite-plus/test";

import { createRevealActivityStore } from "./haloRevealActivity.halo";

describe("haloRevealActivity keyed subscriptions", () => {
  it("notifies exact key, colon-prefix, and global listeners without waking unrelated keys", () => {
    const store = createRevealActivityStore();
    let unrelatedCalls = 0;
    let targetCalls = 0;
    let threadPrefixCalls = 0;
    let globalCalls = 0;

    const unsubUnrelated = store.subscribeKey("env:thread-1:msg-old", () => {
      unrelatedCalls += 1;
    });
    const unsubTarget = store.subscribeKey("env:thread-1:msg-live", () => {
      targetCalls += 1;
    });
    const unsubThread = store.subscribeKey("env:thread-1", () => {
      threadPrefixCalls += 1;
    });
    const unsubGlobal = store.subscribe(() => {
      globalCalls += 1;
    });

    const stop = store.start("env:thread-1:msg-live");
    expect(store.isSettled("env:thread-1:msg-live")).toBe(false);
    expect(store.isSettled("env:thread-1")).toBe(false);
    expect(store.isSettled("env:thread-1:msg-old")).toBe(true);
    expect(unrelatedCalls).toBe(0);
    expect(targetCalls).toBe(1);
    expect(threadPrefixCalls).toBe(1);
    expect(globalCalls).toBe(1);

    stop();
    expect(store.isSettled("env:thread-1:msg-live")).toBe(true);
    expect(store.isSettled("env:thread-1")).toBe(true);
    expect(unrelatedCalls).toBe(0);
    expect(targetCalls).toBe(2);
    expect(threadPrefixCalls).toBe(2);
    expect(globalCalls).toBe(2);

    unsubUnrelated();
    unsubTarget();
    unsubThread();
    unsubGlobal();
  });
});
