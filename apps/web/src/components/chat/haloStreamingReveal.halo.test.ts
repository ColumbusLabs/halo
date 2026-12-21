import { describe, expect, it } from "vite-plus/test";

import {
  advanceRevealState,
  computeRevealStops,
  createRevealProgressCache,
  createRevealState,
  EMPTY_LIVE_REVEAL_BASELINE,
  MAX_DRAIN_SECONDS,
  nextHaloRevealVisitId,
  reconcileRevealOffset,
  REVEAL_TICK_MS,
  shouldAnimateLiveMessageReveal,
  syncRevealTarget,
  updateLiveRevealBaseline,
} from "./haloStreamingReveal.halo";

describe("haloStreamingReveal", () => {
  it("computes word stops keeping markdown prefixes, links, short code, tables, and fences intact", () => {
    expect(computeRevealStops("")).toEqual([]);

    const prose = "## Hello [world](https://example.com) `foo` bar";
    const stops = computeRevealStops(prose);
    const slices = stops.map((stop, index) =>
      prose.slice(index === 0 ? 0 : stops[index - 1]!.end, stop.end),
    );
    expect(slices).toEqual(["## Hello ", "[world](https://example.com) ", "`foo` ", "bar"]);
    expect(stops.every((stop) => !stop.inCode)).toBe(true);

    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    const tableStops = computeRevealStops(table);
    expect(tableStops.map((s) => s.end)).toEqual([10, 20, table.length]);

    const fenced = "Intro\n```ts\nconst x = 1;\nconst y = 2;\n```\nDone";
    const fenceStops = computeRevealStops(fenced);
    expect(fenceStops.some((s) => s.inCode)).toBe(true);
    expect(fenceStops.at(-1)?.end).toBe(fenced.length);
  });

  it("handles CJK characters as individual word stops", () => {
    const text = "你好世界";
    const stops = computeRevealStops(text);
    expect(stops.map((s) => s.end)).toEqual([1, 2, 3, 4]);
  });

  it("reconciles offsets across appends, prefix edits, and unrelated replacements", () => {
    expect(reconcileRevealOffset("hello world", "hello world again", 5)).toBe(5);
    expect(
      reconcileRevealOffset("See [id](url) for details", "See [Title](url) for details", 18),
    ).toBe(21);
    expect(reconcileRevealOffset("completely different text", "brand new response", 10)).toBe(
      "brand new response".length,
    );
  });

  it("reveals the first word immediately when animating initial text and respects reduced motion", () => {
    const text = "Hello world from Halo";
    const animated = createRevealState({
      target: text,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    expect(text.slice(0, animated.revealedOffset)).toBe("Hello ");

    const reduced = createRevealState({
      target: text,
      streaming: true,
      animateInitial: true,
      reduceMotion: true,
    });
    expect(reduced.revealedOffset).toBe(text.length);
  });

  it("drains any remaining backlog within MAX_DRAIN_SECONDS once streaming ends", () => {
    const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    let state = createRevealState({
      target: words,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    state = syncRevealTarget(state, { target: words, streaming: false, reduceMotion: false });
    expect(state.draining).toBe(true);

    let elapsedMs = 0;
    while (state.revealedOffset < words.length && elapsedMs < 5_000) {
      state = advanceRevealState(state, REVEAL_TICK_MS);
      elapsedMs += REVEAL_TICK_MS;
    }
    expect(state.revealedOffset).toBe(words.length);
    expect(state.draining).toBe(false);
    expect(elapsedMs).toBeLessThanOrEqual(MAX_DRAIN_SECONDS * 1000 + REVEAL_TICK_MS * 2);
  });

  it("evicts oldest entries in progress cache and tracks monotonic visit ids", () => {
    const firstVisit = nextHaloRevealVisitId();
    const secondVisit = nextHaloRevealVisitId();
    expect(secondVisit).toBeGreaterThan(firstVisit);
    const cache = createRevealProgressCache(2);
    cache.set("a", { revealedOffset: 1, completed: false, visitId: firstVisit });
    cache.set("b", { revealedOffset: 2, completed: false, visitId: secondVisit });
    cache.set("c", { revealedOffset: 3, completed: true, visitId: secondVisit });
    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")?.revealedOffset).toBe(2);
    expect(cache.get("b")?.visitId).toBe(secondVisit);
    expect(cache.get("c")?.completed).toBe(true);
  });

  it("tracks live reveal baselines so history never animates while fresh messages do", () => {
    const now = Date.parse("2026-06-01T00:01:00.000Z");
    const historyBaseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "env:t1",
      () => [
        { id: "m1", role: "user", createdAt: "2026-06-01T00:00:00.000Z" },
        { id: "m2", role: "assistant", createdAt: "2026-06-01T00:00:10.000Z" },
      ],
      now,
      true,
    );
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: "m2",
        createdAt: "2026-06-01T00:00:10.000Z",
        streaming: false,
        initialMessageIds: historyBaseline.initialIds,
        initialLatestCreatedAtMs: historyBaseline.latestCreatedAtMs,
        threadStartedEmpty: historyBaseline.threadStartedEmpty,
      }),
    ).toBe(false);
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: "m3",
        createdAt: "2026-06-01T00:01:05.000Z",
        streaming: true,
        initialMessageIds: historyBaseline.initialIds,
        initialLatestCreatedAtMs: historyBaseline.latestCreatedAtMs,
        threadStartedEmpty: historyBaseline.threadStartedEmpty,
      }),
    ).toBe(true);
  });
});
