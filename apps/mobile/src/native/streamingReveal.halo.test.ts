import { describe, expect, it } from "vite-plus/test";

import {
  advanceRevealState,
  applyNativeRevealComplete,
  computeRevealStops,
  createNativeRevealSession,
  createRevealProgressCache,
  createRevealState,
  EMPTY_LIVE_REVEAL_BASELINE,
  MAX_DRAIN_SECONDS,
  nextHaloRevealVisitId,
  reconcileRevealOffset,
  resolveHaloMarkdownStreamingConfig,
  REVEAL_TICK_MS,
  shouldAnimateLiveMessageReveal,
  syncNativeRevealSession,
  syncRevealTarget,
  updateLiveRevealBaseline,
  type LiveRevealBaseline,
  type LiveRevealMessage,
  type RevealState,
} from "./streamingReveal.halo";

function revealedChunks(text: string): string[] {
  const stops = computeRevealStops(text);
  return stops.map((stop, index) => text.slice(index === 0 ? 0 : stops[index - 1]!.end, stop.end));
}

function words(count: number, prefix = "word"): string {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");
}

/** Runs the pacer at 30 Hz for `ms`, returning the state and the most stops shown in one tick. */
function run(state: RevealState, ms: number) {
  let current = state;
  let maxStepsPerTick = 0;
  for (let elapsed = 0; elapsed < ms; elapsed += REVEAL_TICK_MS) {
    const next = advanceRevealState(current, REVEAL_TICK_MS);
    if (next.target === current.target && next.stops === current.stops) {
      maxStepsPerTick = Math.max(maxStepsPerTick, next.stopIndex - current.stopIndex);
    }
    current = next;
  }
  return { state: current, maxStepsPerTick };
}

function timeToReveal(state: RevealState, limitMs = 10_000) {
  let current = state;
  let elapsed = 0;
  while (current.revealedOffset < current.target.length && elapsed < limitMs) {
    current = advanceRevealState(current, REVEAL_TICK_MS);
    elapsed += REVEAL_TICK_MS;
  }
  return { state: current, elapsed };
}

describe("resolveHaloMarkdownStreamingConfig", () => {
  it("turns the native pacer off and fades each revealed word", () => {
    const config = resolveHaloMarkdownStreamingConfig(false);
    expect(config.smooth).toBe(false);
    expect(config.animation).toEqual({ type: "fade", duration: 220 });
    expect(config.codeBlockMode).toBe("progressive");
    expect(resolveHaloMarkdownStreamingConfig(false)).toBe(config);
  });

  it("drops the fade with reduce motion", () => {
    const config = resolveHaloMarkdownStreamingConfig(true);
    expect(config).toEqual({
      smooth: false,
      animation: "none",
      codeBlockMode: "progressive",
      tableMode: "progressive",
      mediaMode: "progressive",
    });
    expect(resolveHaloMarkdownStreamingConfig(true)).toBe(config);
  });
});

describe("computeRevealStops", () => {
  it("stops after each prose word with its trailing space", () => {
    expect(revealedChunks("Hello there, world.\n\nNext")).toEqual([
      "Hello ",
      "there, ",
      "world.\n\n",
      "Next",
    ]);
  });

  it("treats CJK characters as words and keeps surrogate pairs together", () => {
    expect(revealedChunks("你好 ok")).toEqual(["你", "好 ", "ok"]);
    const chunks = revealedChunks("𠀀𠀁 hi 😀 ok");
    expect(chunks).toEqual(["𠀀", "𠀁 ", "hi ", "😀 ", "ok"]);
  });

  it("keeps line-leading markdown with the first word", () => {
    expect(
      revealedChunks("## Title here\n- item one\n> quoted\n1. first\n- [x] done task"),
    ).toEqual([
      "## Title ",
      "here\n",
      "- item ",
      "one\n",
      "> quoted\n",
      "1. first\n",
      "- [x] done ",
      "task",
    ]);
  });

  it("ends the stops at a bare prefix when the line ends there", () => {
    expect(revealedChunks("text\n- ")).toEqual(["text\n", "- "]);
  });

  it("reveals links and images whole, URL included", () => {
    const text = "See [the file](file:///Users/a/b%20(c).ts) and ![alt text](img (1).png), done";
    expect(revealedChunks(text)).toEqual([
      "See ",
      "[the file](file:///Users/a/b%20(c).ts) ",
      "and ",
      "![alt text](img (1).png), ",
      "done",
    ]);
  });

  it("does not hold back an unclosed link", () => {
    expect(revealedChunks("see [label](http://exa")).toEqual(["see ", "[label](http://exa"]);
  });

  it("keeps short inline code spans whole", () => {
    expect(revealedChunks("run `vp test run` now")).toEqual(["run ", "`vp test run` ", "now"]);
    const long = `a \`${"x ".repeat(30)}\` b`;
    expect(revealedChunks(long).length).toBeGreaterThan(5);
  });

  it("reveals table rows whole", () => {
    expect(revealedChunks("Intro\n| a | b |\n| - | - |\n| 1 | 2 |\nAfter")).toEqual([
      "Intro\n",
      "| a | b |\n",
      "| - | - |\n",
      "| 1 | 2 |\n",
      "After",
    ]);
  });

  it("chunks fenced code by line, with the opening fence on the first line", () => {
    const text = "Code:\n```ts\nconst a = 1;\n\nconst b = 2;\n```\nDone";
    const stops = computeRevealStops(text);
    expect(revealedChunks(text)).toEqual([
      "Code:\n",
      "```ts\nconst a = 1;\n",
      "\nconst b = 2;\n",
      "```\n",
      "Done",
    ]);
    expect(stops.map((stop) => stop.inCode)).toEqual([false, true, true, true, false]);
  });

  it("splits long code lines into chunks of about 40 characters", () => {
    const line = Array.from({ length: 20 }, (_, index) => `token${index}`).join(" ");
    const chunks = revealedChunks(`\`\`\`\n${line}\n\`\`\``);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks.slice(0, -2)) expect(chunk.length).toBeLessThanOrEqual(60);
  });

  it("always ends at the text's end", () => {
    for (const text of ["a", "  ", "```ts\n", "- ", "word\n\n\n"]) {
      expect(computeRevealStops(text).at(-1)?.end).toBe(text.length);
    }
    expect(computeRevealStops("")).toEqual([]);
  });
});

describe("reconcileRevealOffset", () => {
  it("keeps the place on a pure append", () => {
    expect(reconcileRevealOffset("Hello", "Hello world", 3)).toBe(3);
    expect(reconcileRevealOffset("Hello", "Hello", 9)).toBe(5);
  });

  it("keeps the place when the edit is after it", () => {
    expect(reconcileRevealOffset("Hello [x](y) tail", "Hello [label](y) tail", 4)).toBe(4);
  });

  it("moves the place by a label change before it instead of showing the rest", () => {
    const previous = "See [t3://thread/abc](t3://thread/abc) for details. More text here and more.";
    const next = "See [Fix login](t3://thread/abc) for details. More text here and more.";
    const offset = previous.indexOf("More");
    const reconciled = reconcileRevealOffset(previous, next, offset);
    expect(reconciled).toBe(next.indexOf("More"));
    expect(reconciled).toBeLessThan(next.length);
  });

  it("finds the place when a label change arrives with more text", () => {
    const previous = "See [abc](t3://thread/abc) for the details of the fix.";
    const next = "See [Fix login bug](t3://thread/abc) for the details of the fix. And a lot more.";
    const offset = previous.indexOf("of the fix");
    expect(reconcileRevealOffset(previous, next, offset)).toBe(next.indexOf("of the fix"));
  });

  it("shows unrelated replacement text whole", () => {
    const next = "Completely different content arrives";
    expect(reconcileRevealOffset("Hello world, this is old", next, 10)).toBe(next.length);
  });
});

describe("reveal pacer", () => {
  it("reveals a live first paragraph word by word instead of in one frame", () => {
    const target = words(40);
    let state = createRevealState({
      target,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    // The first word is already in the first frame, so the row never mounts empty.
    expect(state.stopIndex).toBe(1);
    expect(state.revealedOffset).toBe(state.stops[0]!.end);
    const { state: later, maxStepsPerTick } = run(state, 300);
    expect(later.revealedOffset).toBeGreaterThan(0);
    expect(later.revealedOffset).toBeLessThan(target.length);
    expect(maxStepsPerTick).toBeLessThanOrEqual(3);
  });

  it("keeps a steady flow across paragraphs arriving 400–1200 ms apart", () => {
    let text = words(30, "a");
    let state = createRevealState({
      target: text,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    let maxSteps = 0;
    for (const [index, gap] of [400, 1200, 800, 600].entries()) {
      const result = run(state, gap);
      maxSteps = Math.max(maxSteps, result.maxStepsPerTick);
      text = `${text}\n\n${words(30, `p${index}`)}`;
      state = syncRevealTarget(result.state, {
        target: text,
        streaming: true,
        reduceMotion: false,
      });
      expect(state.revealedOffset).toBeLessThan(text.length);
    }
    // No 50 ms dump of the second paragraph: at most a few words a tick.
    expect(maxSteps).toBeLessThanOrEqual(3);
    // The stream ends: the rest drains without slamming in.
    state = syncRevealTarget(state, { target: text, streaming: false, reduceMotion: false });
    expect(state.draining).toBe(true);
    const drained = run(state, 400);
    expect(drained.maxStepsPerTick).toBeLessThanOrEqual(5);
    expect(timeToReveal(state).elapsed).toBeLessThanOrEqual(MAX_DRAIN_SECONDS * 1000 + 100);
  });

  it("drains a single finished paragraph over a fraction of a second", () => {
    const state = createRevealState({
      target: words(40),
      streaming: false,
      animateInitial: true,
      reduceMotion: false,
    });
    expect(state.draining).toBe(true);
    const { state: done, elapsed } = timeToReveal(state);
    expect(done.draining).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(400);
    expect(elapsed).toBeLessThanOrEqual(900);
  });

  it("drains a huge final dump within MAX_DRAIN_SECONDS", () => {
    const state = createRevealState({
      target: words(400),
      streaming: false,
      animateInitial: true,
      reduceMotion: false,
    });
    expect(timeToReveal(state).elapsed).toBeLessThanOrEqual(MAX_DRAIN_SECONDS * 1000 + 50);
  });

  it("shows earlier messages whole with no work", () => {
    const target = words(50);
    const state = createRevealState({
      target,
      streaming: false,
      animateInitial: false,
      reduceMotion: false,
    });
    expect(state.revealedOffset).toBe(target.length);
    expect(state.stops).toEqual([]);
    expect(advanceRevealState(state, REVEAL_TICK_MS)).toBe(state);
  });

  it("shows text whole with reduce motion", () => {
    const target = words(50);
    const state = createRevealState({
      target,
      streaming: true,
      animateInitial: true,
      reduceMotion: true,
    });
    expect(state.revealedOffset).toBe(target.length);
    const paced = createRevealState({
      target,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    const synced = syncRevealTarget(paced, { target, streaming: true, reduceMotion: true });
    expect(synced.revealedOffset).toBe(target.length);
  });

  it("reveals code about 2.5 times faster than prose", () => {
    const prose = createRevealState({
      target: words(200),
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    const codeLines = Array.from({ length: 200 }, (_, index) => `line${index}();`).join("\n");
    const code = createRevealState({
      target: `\`\`\`\n${codeLines}\n\`\`\``,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
    });
    const proseSteps = run(prose, 500).state.stopIndex;
    const codeSteps = run(code, 500).state.stopIndex;
    expect(codeSteps / proseSteps).toBeGreaterThan(2);
    expect(codeSteps / proseSteps).toBeLessThan(3);
  });

  it("paces only the new text of a message that was already streaming", () => {
    const existing = words(30);
    let state = createRevealState({
      target: existing,
      streaming: true,
      animateInitial: false,
      reduceMotion: false,
    });
    expect(state.revealedOffset).toBe(existing.length);
    const next = `${existing}\n\n${words(20, "new")}`;
    state = syncRevealTarget(state, { target: next, streaming: true, reduceMotion: false });
    expect(state.revealedOffset).toBe(existing.length);
    state = advanceRevealState(state, REVEAL_TICK_MS);
    expect(state.revealedOffset).toBeGreaterThan(existing.length);
    expect(state.revealedOffset).toBeLessThan(next.length);
  });

  it("does nothing once caught up", () => {
    const state = run(
      createRevealState({
        target: words(5),
        streaming: false,
        animateInitial: true,
        reduceMotion: false,
      }),
      2_000,
    ).state;
    expect(state.draining).toBe(false);
    expect(advanceRevealState(state, REVEAL_TICK_MS)).toBe(state);
  });
});

describe("createRevealProgressCache", () => {
  it("resumes a remounted row where it left off", () => {
    const cache = createRevealProgressCache();
    cache.set("a", { revealedOffset: 12, completed: false });
    const target = words(20);
    const state = createRevealState({
      target,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
      resumeOffset: cache.get("a")?.revealedOffset,
    });
    expect(state.revealedOffset).toBe(12);
  });

  it("does not replay a finished reveal", () => {
    const target = words(20);
    const state = createRevealState({
      target,
      streaming: false,
      animateInitial: true,
      reduceMotion: false,
      resumeOffset: target.length,
    });
    expect(state.revealedOffset).toBe(target.length);
    expect(state.draining).toBe(false);
  });

  it("forgets the oldest entry past capacity", () => {
    const cache = createRevealProgressCache(2);
    cache.set("a", { revealedOffset: 1, completed: false });
    cache.set("b", { revealedOffset: 1, completed: false });
    cache.set("a", { revealedOffset: 2, completed: false });
    cache.set("c", { revealedOffset: 1, completed: true });
    expect(cache.has("b")).toBe(false);
    expect(cache.get("a")?.revealedOffset).toBe(2);
    expect(cache.get("c")?.completed).toBe(true);
  });

  it("tracks visit ids so returning to a chat does not reuse stale reveal offsets", () => {
    const firstVisit = nextHaloRevealVisitId();
    const secondVisit = nextHaloRevealVisitId();
    expect(secondVisit).toBeGreaterThan(firstVisit);
    const cache = createRevealProgressCache();
    cache.set("a", { revealedOffset: 12, completed: false, visitId: firstVisit });
    expect(cache.get("a")?.visitId).toBe(firstVisit);
    expect(cache.get("a")?.visitId).not.toBe(secondVisit);
  });
});

describe("live reveal baseline", () => {
  const now = Date.parse("2026-12-07T12:00:00.000Z");
  const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  const message = (id: string, role: string, offsetMs: number): LiveRevealMessage => ({
    id,
    role,
    createdAt: at(offsetMs),
  });
  const animates = (baseline: LiveRevealBaseline, entry: LiveRevealMessage) =>
    shouldAnimateLiveMessageReveal({
      messageId: entry.id,
      createdAt: entry.createdAt,
      initialMessageIds: baseline.initialIds,
      initialLatestCreatedAtMs: baseline.latestCreatedAtMs,
      threadStartedEmpty: baseline.threadStartedEmpty,
    });
  const history = [
    message("u1", "user", -600_000),
    message("a1", "assistant", -590_000),
    message("u2", "user", -300_000),
    message("a2", "assistant", -290_000),
  ];

  it("waits for a feed that loads after opening empty, then keeps its history still", () => {
    const empty = updateLiveRevealBaseline(EMPTY_LIVE_REVEAL_BASELINE, "t1", () => [], now);
    expect(empty.seeded).toBe(false);
    expect(updateLiveRevealBaseline(empty, "t1", () => [], now)).toBe(empty);
    const loaded = updateLiveRevealBaseline(empty, "t1", () => history, now);
    expect(loaded.seeded).toBe(true);
    expect(history.some((entry) => animates(loaded, entry))).toBe(false);
    expect(updateLiveRevealBaseline(loaded, "t1", () => [...history], now)).toBe(loaded);
    expect(animates(loaded, message("a3", "assistant", 1_000))).toBe(true);
  });

  it("animates the first reply in a new thread, even after a long wait", () => {
    const user = message("u1", "user", -500);
    const baseline = updateLiveRevealBaseline(EMPTY_LIVE_REVEAL_BASELINE, "t1", () => [user], now);
    expect(baseline.threadStartedEmpty).toBe(true);
    expect(animates(baseline, user)).toBe(false);
    expect(animates(baseline, message("a1", "assistant", 5_000))).toBe(true);
  });

  it("animates a brand-new reply that arrives with the first message", () => {
    const user = message("u1", "user", -800);
    const reply = message("a1", "assistant", -100);
    const baseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => [user, reply],
      now,
    );
    expect(animates(baseline, reply)).toBe(true);
    expect(animates(baseline, user)).toBe(false);
  });

  it("keeps earlier messages loaded later still", () => {
    const baseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => history.slice(2),
      now,
    );
    expect(animates(baseline, message("a0", "assistant", -900_000))).toBe(false);
  });

  it("starts over when the thread changes", () => {
    const first = updateLiveRevealBaseline(EMPTY_LIVE_REVEAL_BASELINE, "t1", () => history, now);
    const switched = updateLiveRevealBaseline(first, "t2", () => [], now);
    expect(switched.threadKey).toBe("t2");
    expect(switched.seeded).toBe(false);
    const other = [message("x1", "user", -60_000), message("x2", "assistant", -50_000)];
    const seeded = updateLiveRevealBaseline(switched, "t2", () => other, now);
    expect(seeded.initialIds.has("x2")).toBe(true);
    expect(seeded.initialIds.has("a2")).toBe(false);
  });

  it("shows a reply that was already streaming on open without replaying it", () => {
    const streaming = message("a3", "assistant", -2_000);
    const baseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => [...history, streaming],
      now,
    );
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: streaming.id,
        createdAt: streaming.createdAt,
        streaming: true,
        initialMessageIds: baseline.initialIds,
        initialLatestCreatedAtMs: baseline.latestCreatedAtMs,
        threadStartedEmpty: baseline.threadStartedEmpty,
      }),
    ).toBe(false);
  });

  it("animates a newly streaming reply on an existing thread even if clocks are skewed", () => {
    const baseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => [...history, message("u3", "user", 5_000)],
      now,
    );
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: "a3",
        createdAt: new Date(now + 1_000).toISOString(),
        streaming: true,
        initialMessageIds: baseline.initialIds,
        initialLatestCreatedAtMs: baseline.latestCreatedAtMs,
        threadStartedEmpty: baseline.threadStartedEmpty,
      }),
    ).toBe(true);
  });

  it("does not replay an already-streaming reply that arrives when stale cache syncs live", () => {
    const stale = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => history,
      now,
      false,
    );
    expect(stale.liveSettled).toBe(false);

    const syncedStreaming = message("a3", "assistant", -1_000);
    const synced = updateLiveRevealBaseline(
      stale,
      "t1",
      () => [...history, message("u3", "user", -2_000), syncedStreaming],
      now,
      true,
    );
    expect(synced.liveSettled).toBe(true);
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: syncedStreaming.id,
        createdAt: syncedStreaming.createdAt,
        streaming: true,
        initialMessageIds: synced.initialIds,
        initialLatestCreatedAtMs: synced.latestCreatedAtMs,
        threadStartedEmpty: synced.threadStartedEmpty,
      }),
    ).toBe(false);
    expect(animates(synced, message("a4", "assistant", 2_000))).toBe(true);
  });

  it("still animates the first reply when a brand-new user-only thread syncs live", () => {
    const user = message("u1", "user", -500);
    const stale = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => [user],
      now,
      false,
    );
    const live = updateLiveRevealBaseline(stale, "t1", () => [user], now, true);
    expect(live.liveSettled).toBe(true);
    expect(live.threadStartedEmpty).toBe(true);
    expect(animates(live, message("a1", "assistant", 2_000))).toBe(true);
  });

  it("re-absorbs replies that arrived while an already-open chat went stale and resynced", () => {
    const liveInitial = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "t1",
      () => history,
      now,
      true,
    );
    expect(liveInitial.liveSettled).toBe(true);

    // App backgrounds or loses live confirmation while thread stays mounted.
    const staleAgain = updateLiveRevealBaseline(liveInitial, "t1", () => history, now, false);
    expect(staleAgain.liveSettled).toBe(false);

    // Notification / reconnect delivers an assistant reply that started while away.
    const arrivedAway = message("a3", "assistant", 5_000);
    const resynced = updateLiveRevealBaseline(
      staleAgain,
      "t1",
      () => [...history, message("u3", "user", 4_000), arrivedAway],
      now + 6_000,
      true,
    );
    expect(resynced.liveSettled).toBe(true);
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: arrivedAway.id,
        createdAt: arrivedAway.createdAt,
        streaming: true,
        initialMessageIds: resynced.initialIds,
        initialLatestCreatedAtMs: resynced.latestCreatedAtMs,
        threadStartedEmpty: resynced.threadStartedEmpty,
      }),
    ).toBe(false);
    expect(animates(resynced, message("a4", "assistant", 9_000))).toBe(true);
  });

  it("does not animate messages without a usable time", () => {
    expect(
      shouldAnimateLiveMessageReveal({
        messageId: "x",
        createdAt: "not a date",
        initialMessageIds: new Set(),
        initialLatestCreatedAtMs: null,
        threadStartedEmpty: true,
      }),
    ).toBe(false);
  });
});

describe("native reveal session", () => {
  it("starts with the first word immediately, bumps revision per target burst, and ignores stale completion events", () => {
    const first = words(20, "a");
    let session = createNativeRevealSession({
      rowKey: "row-1",
      visitId: 7,
      target: first,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
      revision: 1,
    });
    expect(session.nativeEnabled).toBe(true);
    expect(session.revealing).toBe(true);
    expect(session.initialOffset).toBe(session.stops[0]?.end);
    expect(session.stops.at(-1)?.end).toBe(first.length);

    const second = `${first}\n\n${words(20, "b")}`;
    const synced = syncNativeRevealSession(session, {
      target: second,
      streaming: true,
      reduceMotion: false,
    });
    expect(synced.revision).toBe(2);
    expect(synced.revealing).toBe(true);
    expect(synced.stops.at(-1)?.end).toBe(second.length);

    // Stale revision 1 completion must be ignored.
    expect(
      applyNativeRevealComplete(synced, {
        rowKey: "row-1",
        visitId: 7,
        revision: 1,
        revealedOffset: first.length,
        completed: false,
      }),
    ).toBe(synced);

    // Wrong rowKey or visitId must be ignored.
    expect(
      applyNativeRevealComplete(synced, {
        rowKey: "row-2",
        visitId: 7,
        revision: 2,
        revealedOffset: second.length,
        completed: false,
      }),
    ).toBe(synced);
    expect(
      applyNativeRevealComplete(synced, {
        rowKey: "row-1",
        visitId: 8,
        revision: 2,
        revealedOffset: second.length,
        completed: false,
      }),
    ).toBe(synced);

    // Stream ends while revealing: reuses precomputed stops and keeps revealing until native drains.
    const draining = syncNativeRevealSession(synced, {
      target: second,
      streaming: false,
      reduceMotion: false,
    });
    expect(draining.revision).toBe(3);
    expect(draining.streaming).toBe(false);
    expect(draining.revealing).toBe(true);
    expect(draining.stops).toBe(synced.stops);

    // Matching revision 3 completion settles the row and turns native pacing off.
    const settled = applyNativeRevealComplete(draining, {
      rowKey: "row-1",
      visitId: 7,
      revision: 3,
      revealedOffset: second.length,
      completed: true,
    });
    expect(settled.revealing).toBe(false);
    expect(settled.nativeEnabled).toBe(false);
    expect(settled.initialOffset).toBe(second.length);
  });

  it("paces only newly appended text on an already-streaming reply and skips in-place edits on settled rows", () => {
    const existing = words(15, "pre");
    let session = createNativeRevealSession({
      rowKey: "row-stream",
      visitId: 2,
      target: existing,
      streaming: true,
      animateInitial: false,
      reduceMotion: false,
      revision: 1,
    });
    expect(session.revealing).toBe(false);
    expect(session.nativeEnabled).toBe(true);
    expect(session.initialOffset).toBe(existing.length);

    const appended = `${existing} ${words(10, "new")}`;
    session = syncNativeRevealSession(session, {
      target: appended,
      streaming: true,
      reduceMotion: false,
    });
    expect(session.revealing).toBe(true);
    expect(session.initialOffset).toBe(existing.length);
    expect(session.stops.at(-1)?.end).toBe(appended.length);

    // Settled history message getting an in-place link label update stays settled.
    const history = createNativeRevealSession({
      rowKey: "row-hist",
      visitId: 2,
      target: "See [abc](t3://thread/1) done.",
      streaming: false,
      animateInitial: false,
      reduceMotion: false,
      revision: 1,
    });
    expect(history.nativeEnabled).toBe(false);
    const updatedHistory = syncNativeRevealSession(history, {
      target: "See [Fix login](t3://thread/1) done.",
      streaming: false,
      reduceMotion: false,
    });
    expect(updatedHistory.revealing).toBe(false);
    expect(updatedHistory.nativeEnabled).toBe(false);
  });

  it("immediately settles and disables native pacing when reduce motion turns on", () => {
    const target = words(25);
    const active = createNativeRevealSession({
      rowKey: "row-rm",
      visitId: 3,
      target,
      streaming: true,
      animateInitial: true,
      reduceMotion: false,
      revision: 1,
    });
    expect(active.revealing).toBe(true);
    const reduced = syncNativeRevealSession(active, {
      target,
      streaming: true,
      reduceMotion: true,
    });
    expect(reduced.revealing).toBe(false);
    expect(reduced.nativeEnabled).toBe(false);
    expect(reduced.initialOffset).toBe(target.length);
  });
});
