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
});
