import { describe, expect, it } from "vite-plus/test";

import { computeRevealStops } from "./revealStops.halo.ts";

function revealedChunks(text: string): string[] {
  const stops = computeRevealStops(text);
  return stops.map((stop, index) => text.slice(index === 0 ? 0 : stops[index - 1]!.end, stop.end));
}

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

  it("keeps a heading, link, and inline code on one line, and a table at the end, intact", () => {
    expect(revealedChunks("## Hello [world](https://example.com) `foo` bar")).toEqual([
      "## Hello ",
      "[world](https://example.com) ",
      "`foo` ",
      "bar",
    ]);
    expect(revealedChunks("| a | b |\n| - | - |\n| 1 | 2 |")).toEqual([
      "| a | b |\n",
      "| - | - |\n",
      "| 1 | 2 |",
    ]);
  });

  it.each([
    ["word\n\n", "word\n\n\nnext"],
    // The blank line has no newline yet, so it is scanned as a line of its own.
    ["word\n  ", "word\n  \nnext"],
  ])("resumes %j into %j as a fresh scan does", (previous, next) => {
    computeRevealStops("\u0000");
    const fresh = computeRevealStops(next);
    computeRevealStops("\u0000");
    computeRevealStops(previous);
    expect(computeRevealStops(next)).toEqual(fresh);
  });

  it("resumes to the same stops as a fresh scan however the text is split", () => {
    const fragments = [
      "word ",
      "a",
      "\n",
      "\n\n",
      "  ",
      "\t",
      "\r\n",
      "\r",
      "```",
      "```ts\n",
      "~~~\n",
      "`",
      "- ",
      "> ",
      "1. ",
      "| a | b |\n",
      "|",
      "[l](u)",
      "[l](",
      "](",
      "\\",
      "日本",
      "𠀀",
      "\u3000",
      "# H\n",
      "    const value = computeSomethingLong(first, second);\n",
      "\n   \n",
    ];
    let seed = 1;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    let comparisons = 0;
    const mismatches: Array<{ previous: string; next: string }> = [];
    while (comparisons < 3_000) {
      let text = "";
      for (let appended = 0; appended < 30; appended++) {
        const fragment = fragments[random(fragments.length)]!;
        const next =
          text + (random(4) === 0 ? fragment.slice(0, 1 + random(fragment.length)) : fragment);
        computeRevealStops("\u0000");
        const fresh = computeRevealStops(next);
        computeRevealStops("\u0000");
        computeRevealStops(text);
        const resumed = computeRevealStops(next);
        comparisons++;
        if (JSON.stringify(resumed) !== JSON.stringify(fresh)) {
          mismatches.push({ previous: text, next });
        }
        text = next;
      }
    }
    expect(mismatches.slice(0, 3)).toEqual([]);
  });

  it("resumes interleaved concurrent streams identically to fresh scans", () => {
    const flushCache = () => {
      for (let i = 0; i < 12; i++) computeRevealStops(`\u0000flush-${i}`);
    };
    const streams = [
      "## Alpha\n\nHere is a long single-line paragraph with [a link](https://example.com/a) and `inline code` followed by more prose words to trigger intra-line checkpoints.\n\n```ts\nconst veryLongCodeLine = firstArgument + secondArgument + thirdArgument + fourthArgument;\n```\nDone A",
      "- [ ] task one with `short` span and [docs](https://example.com/b) and unclosed [bracket then more words and still more words\nNext B",
      "> quoted line with ![img](pic (1).png) and 日本語 words and `unclosed backtick followed by more than forty characters of prose text after it to clear the lookahead window` end C",
    ];
    const maxLen = Math.max(...streams.map((s) => s.length));
    const latest: Array<ReturnType<typeof computeRevealStops>> = [];

    flushCache();
    for (let len = 5; len <= maxLen + 5; len += 5) {
      for (let s = 0; s < streams.length; s++) {
        const text = streams[s]!.slice(0, Math.min(len, streams[s]!.length));
        latest[s] = computeRevealStops(text);
      }
    }

    for (let s = 0; s < streams.length; s++) {
      flushCache();
      expect(latest[s]).toEqual(computeRevealStops(streams[s]!));
    }
  });

  it("never returns stale stops on mid-string edits", () => {
    const before = "alpha beta gamma delta epsilon [link](https://example.com/old) zeta eta theta";
    const edited =
      "alpha beta gamma DELTA epsilon [link](https://example.com/old) zeta eta theta more";
    computeRevealStops(before);
    const afterEdit = computeRevealStops(edited);
    for (let i = 0; i < 12; i++) computeRevealStops(`\u0000edit-${i}`);
    expect(afterEdit).toEqual(computeRevealStops(edited));
  });
});
