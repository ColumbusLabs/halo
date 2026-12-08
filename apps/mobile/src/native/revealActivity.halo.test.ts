import { describe, expect, it, vi } from "vite-plus/test";

import { createRevealActivityStore } from "./revealActivity.halo";

describe("reveal activity", () => {
  it("keeps a reply unsettled until every leaf under it finishes", () => {
    const store = createRevealActivityStore();
    const stopFirst = store.start("env:thread:message:0/");
    const stopSecond = store.start("env:thread:message:120/:4");
    expect(store.isSettled("env:thread:message")).toBe(false);
    stopFirst();
    expect(store.isSettled("env:thread:message")).toBe(false);
    stopSecond();
    expect(store.isSettled("env:thread:message")).toBe(true);
    expect(store.isAnyActive()).toBe(false);
  });

  it("does not hold a reply whose id is only a prefix of another's", () => {
    const store = createRevealActivityStore();
    store.start("env:thread:message-2:0/");
    expect(store.isSettled("env:thread:message")).toBe(true);
    expect(store.isSettled("env:thread:message-2")).toBe(false);
  });

  it("counts a remounted leaf with the same key until both stop, and ignores a repeated stop", () => {
    const store = createRevealActivityStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const stopOld = store.start("reply:0/");
    const stopNew = store.start("reply:0/");
    stopOld();
    stopOld();
    expect(store.isSettled("reply")).toBe(false);
    stopNew();
    expect(store.isSettled("reply")).toBe(true);
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
