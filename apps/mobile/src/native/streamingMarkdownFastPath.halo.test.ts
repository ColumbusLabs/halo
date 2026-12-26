import { describe, expect, it } from "vite-plus/test";

import {
  extractStreamingLinkUrls,
  markdownNeedsBlockCollection,
} from "./streamingMarkdownFastPath.halo";

describe("markdownNeedsBlockCollection", () => {
  it("returns false for pure prose, headings, lists (including nested), quotes, emphasis, and inline code", () => {
    expect(markdownNeedsBlockCollection("")).toBe(false);
    expect(
      markdownNeedsBlockCollection(
        "## Summary\n\nHere is **bold** and *italic* prose with `inlineCode()`.\n\n- item one\n    - nested item\n    1. nested numbered\n\n> A blockquote.",
      ),
    ).toBe(false);
  });

  it("returns true for fenced/indented code blocks, images, links, autolinks, and reference definitions", () => {
    expect(markdownNeedsBlockCollection("Look:\n```ts\nconst x = 1;\n```")).toBe(true);
    expect(markdownNeedsBlockCollection("Look:\n~~~sh\necho hi\n~~~")).toBe(true);
    expect(markdownNeedsBlockCollection("Code:\n\n    const x = 1;")).toBe(true);
    expect(markdownNeedsBlockCollection("Code:\n\n\tconst x = 1;")).toBe(true);
    expect(markdownNeedsBlockCollection("See ![diagram](diagram.png)")).toBe(true);
    expect(markdownNeedsBlockCollection("Open [notes](file:///a/notes.md)")).toBe(true);
    expect(markdownNeedsBlockCollection("Visit https://example.com/docs")).toBe(true);
    expect(markdownNeedsBlockCollection("Visit www.example.com")).toBe(true);
    expect(markdownNeedsBlockCollection("Jump to t3-thread://abc")).toBe(true);
    expect(markdownNeedsBlockCollection("See [ref]\n\n[ref]: https://example.com")).toBe(true);
  });
});

describe("extractStreamingLinkUrls", () => {
  it("returns empty array for pure prose and image-only markdown", () => {
    expect(extractStreamingLinkUrls("Hello world, no links here.")).toEqual([]);
    expect(extractStreamingLinkUrls("![alt text](https://example.com/img.png)")).toEqual([]);
  });

  it("extracts inline links, angle-bracket destinations, parenthesized URLs, autolinks, and bare t3 links", () => {
    const markdown = [
      "See [file](<file:///Users/a/my file.ts>) and [docs](https://example.com/a_(b)).",
      'Also [titled](https://example.com/t "Title") and <t3-thread://abc-123>.',
      "Bare thread t3-thread://bare-99, context t3-context://ctx-1.",
      "Duplicate [again](https://example.com/t) and image ![pic](https://example.com/pic.png).",
    ].join("\n");

    expect(extractStreamingLinkUrls(markdown)).toEqual([
      "file:///Users/a/my file.ts",
      "https://example.com/a_(b)",
      "https://example.com/t",
      "t3-thread://abc-123",
      "t3-thread://bare-99",
      "t3-context://ctx-1",
    ]);
  });

  it("matches full-scan behavior across incremental chunks, multi-line constructs, and prefix edits", () => {
    // Indented nested list marker splits across chunks: true while incomplete (`    -`), false once ` item` arrives.
    expect(markdownNeedsBlockCollection("Intro\n    -")).toBe(true);
    expect(markdownNeedsBlockCollection("Intro\n    - item")).toBe(false);
    expect(markdownNeedsBlockCollection("Intro\n    1.")).toBe(true);
    expect(markdownNeedsBlockCollection("Intro\n    1. item")).toBe(false);

    // Multi-line reference link definition spanning newlines.
    expect(markdownNeedsBlockCollection("See [ref]\n\n[ref\n")).toBe(false);
    expect(markdownNeedsBlockCollection("See [ref]\n\n[ref\n]: https://example.com")).toBe(true);

    // Split fence & URL tokens across chunk boundaries within a single long prose line.
    const longProse = "Plain streaming words without special syntax. ".repeat(40);
    expect(markdownNeedsBlockCollection(longProse + "``")).toBe(false);
    expect(markdownNeedsBlockCollection(longProse + "```")).toBe(true);

    expect(markdownNeedsBlockCollection(longProse + "www")).toBe(false);
    expect(markdownNeedsBlockCollection(longProse + "www.example.com")).toBe(true);

    // Incremental link extraction preserves exact order and handles shrinking/edited prefixes.
    const mixed =
      "Start prose\nSee [one](https://a.test) and <https://b.test>\nMore plain text\nBare t3-thread://t1 and [two](https://c.test)";
    const titled = 'See [doc](docs.md\n  "Docs") [guide](<guide file.md>\n\n  "Guide")';
    const examples = [
      "Start prose\n    const value = 1",
      "Start prose\n\tconst value = 1",
      "Start prose\n  [ref]: notes.md",
      "Read [ref]\r\r[ref]: notes.md",
      "Intro\u2028\u00a0[ref]: notes.md",
      "Intro\u2029\u2003[ref\ncontinued]: notes.md",
      "Intro\n\u00a0[ref]: notes.md",
      mixed,
      titled,
    ];
    const scan = (text: string) => ({
      collect: markdownNeedsBlockCollection(text),
      links: extractStreamingLinkUrls(text),
    });
    for (const text of examples) {
      // Descending prefixes cannot reuse either single-entry cache.
      scan("[reset](reset.md)");
      const fresh = Array.from({ length: text.length }, (_, i) =>
        scan(text.slice(0, text.length - i)),
      ).reverse();
      scan("[reset](reset.md)");
      for (let end = 1; end <= text.length; end++) {
        expect(scan(text.slice(0, end))).toEqual(fresh[end - 1]);
      }
    }
    expect(extractStreamingLinkUrls(mixed)).toEqual([
      "https://a.test",
      "https://c.test",
      "https://b.test",
      "t3-thread://t1",
    ]);
    expect(extractStreamingLinkUrls(titled)).toEqual(["docs.md", "guide file.md"]);
    // Prefix edit/shrink falls back to a full scan cleanly.
    expect(extractStreamingLinkUrls("Replaced [only](https://z.test)")).toEqual(["https://z.test"]);
    expect(markdownNeedsBlockCollection("Replaced plain text")).toBe(false);
  });
});
