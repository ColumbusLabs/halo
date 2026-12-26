// Skips 30Hz C++ block collection on pure-prose streaming replies and pre-extracts links
// before the pacer reveals them so markdownStyle does not trigger segment teardowns mid-stream.

import { useMemo } from "react";

const BLOCK_OR_LINK_CANDIDATE_PATTERN =
  /```|~~~|!\[|\]\(|:\/\/|\bwww\.|<https?:\/\/|t3-(?:thread|context|citation):|^\s*\[[^\]]+\]:|(?:^|\n)(?: {4}|\t)(?![-*+]\s|\d+\.\s)\S/im;

// Same non-line-start candidates, used to scan only the new suffix of a long prose line once we
// know the line itself does not start with an indented code block or reference-definition `[`.
const INLINE_BLOCK_OR_LINK_CANDIDATE_PATTERN =
  /```|~~~|!\[|\]\(|:\/\/|\bwww\.|<https?:\/\/|t3-(?:thread|context|citation):/i;
// Longest inline candidate (`t3-citation:` = 12 chars) plus word-boundary slack (`\bwww.`).
const INLINE_CANDIDATE_OVERLAP = 16;

const INLINE_LINK_URL_PATTERN =
  /!?\[(?:\\.|[^\]\n])*\]\((?:<([^>\n]+)>|((?:[^()\s\n]|\([^()\s\n]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/gu;

const ANGLE_AUTOLINK_PATTERN = /<((?:https?|file|t3-[a-z0-9-]+):\/\/[^>\s\n]+)>/giu;

const BARE_CUSTOM_SCHEME_PATTERN =
  /(?:^|[\s(>])((?:t3-(?:thread|context|citation)):\/\/[^\s<>()]+)/giu;

const EMPTY_URLS: ReadonlyArray<string> = [];
const EMPTY_FILE_HREFS: ReadonlySet<string> = new Set();

interface BlockCollectionScan {
  readonly text: string;
  readonly result: boolean;
  /** True when a match already lies completely inside `0..completeEnd` (monotonic on append). */
  readonly matchedInCompletedLines: boolean;
  /** Index immediately after the last `\n` in `text`, or `0` when `text` has no newline. */
  readonly completeEnd: number;
  /** Start offset of an unclosed `^\s*[` reference-definition candidate in completed lines, or `-1`. */
  readonly pendingRefBracketStart: number;
}

interface LinkExtractionScan {
  readonly text: string;
  readonly completeEnd: number;
  readonly completedInline: ReadonlySet<string>;
  readonly completedAngle: ReadonlySet<string>;
  readonly completedBare: ReadonlySet<string>;
  readonly tailHadLinks: boolean;
  readonly result: ReadonlyArray<string>;
}

let lastBlockScan: BlockCollectionScan | null = null;
let lastBlockAppendedFrom: string | null = null;
let lastLinkScan: LinkExtractionScan | null = null;

function lineHasLineStartCandidate(text: string, lineStart: number): boolean {
  if (lineStart >= text.length) return true;
  const first = text.charCodeAt(lineStart);
  if (first === 0x09 /* \t */ || first === 0x5b /* [ */) return true;
  if (first !== 0x20 /* space */) return false;
  let cursor = lineStart;
  while (cursor < text.length && text.charCodeAt(cursor) === 0x20) {
    cursor += 1;
    if (cursor - lineStart >= 4) return true;
  }
  if (cursor >= text.length) {
    // Up to 3 trailing spaces so far; more spaces or `[` could still arrive on this line.
    return true;
  }
  const afterSpaces = text.charCodeAt(cursor);
  return afterSpaces === 0x09 /* \t */ || afterSpaces === 0x5b; /* [ */
}

function advancePendingRefBracketStart(
  text: string,
  from: number,
  to: number,
  initialStart: number,
): number {
  let pendingStart = initialStart;
  let lineStart = from;
  while (lineStart < to) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 || newline >= to ? to : newline;
    if (pendingStart !== -1) {
      const closeBracket = text.indexOf("]", lineStart);
      if (closeBracket !== -1 && closeBracket < lineEnd) {
        pendingStart = -1;
      }
    }
    if (pendingStart === -1) {
      let cursor = lineStart;
      while (
        cursor < lineEnd &&
        (text.charCodeAt(cursor) === 0x20 || text.charCodeAt(cursor) === 0x09)
      ) {
        cursor += 1;
      }
      if (cursor < lineEnd && text.charCodeAt(cursor) === 0x5b /* [ */) {
        const closeBracket = text.indexOf("]", cursor + 1);
        if (closeBracket === -1 || closeBracket >= lineEnd) {
          pendingStart = lineStart;
        }
      }
    }
    if (newline === -1 || newline >= to) break;
    lineStart = newline + 1;
  }
  return pendingStart;
}

/**
 * False when `markdown` contains no code blocks, images, or link/URL candidates. While false during
 * streaming, omitting `renderers`, `resolveImageSource`, and `onLinksChange` disables
 * `EnrichedMarkdownText`'s synchronous JS C++ `collect()` pass on every reveal tick.
 */
export function markdownNeedsBlockCollection(markdown: string): boolean {
  if (markdown.length === 0) return false;
  if (lastBlockScan !== null) {
    if (lastBlockScan.text === markdown) return lastBlockScan.result;
    if (markdown.startsWith(lastBlockScan.text)) {
      lastBlockAppendedFrom = lastBlockScan.text;
      if (lastBlockScan.matchedInCompletedLines) {
        lastBlockScan = {
          text: markdown,
          result: true,
          matchedInCompletedLines: true,
          completeEnd: lastBlockScan.completeEnd,
          pendingRefBracketStart: -1,
        };
        return true;
      }
      const completeEnd = markdown.lastIndexOf("\n") + 1;
      const sameIncompleteLine = completeEnd === lastBlockScan.completeEnd;
      let result: boolean;
      let matchedInCompletedLines = false;
      if (
        sameIncompleteLine &&
        !lastBlockScan.result &&
        lastBlockScan.pendingRefBracketStart === -1 &&
        !lineHasLineStartCandidate(lastBlockScan.text, completeEnd)
      ) {
        const inlineStart = Math.max(
          completeEnd,
          lastBlockScan.text.length - INLINE_CANDIDATE_OVERLAP,
        );
        result = INLINE_BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown.slice(inlineStart));
      } else {
        const scanStart =
          lastBlockScan.pendingRefBracketStart !== -1
            ? lastBlockScan.pendingRefBracketStart
            : lastBlockScan.completeEnd;
        const tail = scanStart === 0 ? markdown : markdown.slice(scanStart);
        result = BLOCK_OR_LINK_CANDIDATE_PATTERN.test(tail);
        matchedInCompletedLines =
          result &&
          completeEnd > scanStart &&
          BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown.slice(scanStart, completeEnd));
      }
      const pendingRefBracketStart = matchedInCompletedLines
        ? -1
        : completeEnd > lastBlockScan.completeEnd
          ? advancePendingRefBracketStart(
              markdown,
              lastBlockScan.completeEnd,
              completeEnd,
              lastBlockScan.pendingRefBracketStart,
            )
          : lastBlockScan.pendingRefBracketStart;
      lastBlockScan = {
        text: markdown,
        result,
        matchedInCompletedLines,
        completeEnd,
        pendingRefBracketStart,
      };
      return result;
    }
  }
  lastBlockAppendedFrom = null;
  const result = BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown);
  const completeEnd = markdown.lastIndexOf("\n") + 1;
  const matchedInCompletedLines =
    result &&
    completeEnd > 0 &&
    BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown.slice(0, completeEnd));
  const pendingRefBracketStart =
    matchedInCompletedLines || completeEnd === 0
      ? -1
      : advancePendingRefBracketStart(markdown, 0, completeEnd, -1);
  lastBlockScan = {
    text: markdown,
    result,
    matchedInCompletedLines,
    completeEnd,
    pendingRefBracketStart,
  };
  return result;
}

// A link title may start after any amount of whitespace, including newlines. Keep
// the destination with a blank or quoted continuation until the title line closes.
function completedLinkBoundary(markdown: string): number {
  let end = markdown.length;
  let start =
    lastBlockScan?.text === markdown && !lastBlockScan.matchedInCompletedLines
      ? lastBlockScan.completeEnd
      : markdown.lastIndexOf("\n") + 1;
  while (start > 0) {
    const first = markdown.slice(start, end).trimStart()[0];
    if (first !== undefined && first !== '"' && first !== "'") break;
    end = start - 1;
    const previousStart = end === 0 ? 0 : markdown.lastIndexOf("\n", end - 1) + 1;
    const previous = markdown.slice(previousStart, end);
    if (previous.trim() && !previous.includes("](")) break;
    start = previousStart;
  }
  return start;
}

function scanChunkLinks(
  chunk: string,
  inlineOut: string[],
  angleOut: string[],
  bareOut: string[],
): boolean {
  let found = false;
  let match: RegExpExecArray | null;
  INLINE_LINK_URL_PATTERN.lastIndex = 0;
  while ((match = INLINE_LINK_URL_PATTERN.exec(chunk)) !== null) {
    if (match[0].startsWith("!")) continue;
    const raw = (match[1] ?? match[2])?.trim();
    if (raw) {
      inlineOut.push(raw);
      found = true;
    }
  }
  ANGLE_AUTOLINK_PATTERN.lastIndex = 0;
  while ((match = ANGLE_AUTOLINK_PATTERN.exec(chunk)) !== null) {
    const raw = match[1]?.trim();
    if (raw) {
      angleOut.push(raw);
      found = true;
    }
  }
  BARE_CUSTOM_SCHEME_PATTERN.lastIndex = 0;
  while ((match = BARE_CUSTOM_SCHEME_PATTERN.exec(chunk)) !== null) {
    const raw = match[1]?.trim().replace(/[.,;:!?]+$/, "");
    if (raw) {
      bareOut.push(raw);
      found = true;
    }
  }
  return found;
}

function mergeOrderedUniqueUrls(
  completedInline: ReadonlySet<string>,
  tailInline: ReadonlyArray<string>,
  completedAngle: ReadonlySet<string>,
  tailAngle: ReadonlyArray<string>,
  completedBare: ReadonlySet<string>,
  tailBare: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (
    completedInline.size === 0 &&
    tailInline.length === 0 &&
    completedAngle.size === 0 &&
    tailAngle.length === 0 &&
    completedBare.size === 0 &&
    tailBare.length === 0
  ) {
    return EMPTY_URLS;
  }
  const urls = new Set<string>(completedInline);
  for (const url of tailInline) urls.add(url);
  for (const url of completedAngle) urls.add(url);
  for (const url of tailAngle) urls.add(url);
  for (const url of completedBare) urls.add(url);
  for (const url of tailBare) urls.add(url);
  return urls.size === 0 ? EMPTY_URLS : [...urls];
}

function appendNewToSet(
  existing: ReadonlySet<string>,
  additions: ReadonlyArray<string>,
): { readonly set: ReadonlySet<string>; readonly changed: boolean } {
  let next: Set<string> | null = null;
  for (const item of additions) {
    if (existing.has(item)) continue;
    next ??= new Set(existing);
    next.add(item);
  }
  return next === null ? { set: existing, changed: false } : { set: next, changed: true };
}

/**
 * Extracts link target URLs from full incoming markdown before the pacer slices it, so
 * `linkVariants` and `linkPillContent` stay stable as links reveal word by word.
 */
export function extractStreamingLinkUrls(markdown: string): ReadonlyArray<string> {
  if (markdown.length === 0 || !markdownNeedsBlockCollection(markdown)) {
    return EMPTY_URLS;
  }
  if (lastLinkScan?.text === markdown) return lastLinkScan.result;
  const completeEnd = completedLinkBoundary(markdown);
  if (lastLinkScan !== null) {
    if (
      (lastBlockScan !== null &&
        lastBlockScan.text === markdown &&
        lastBlockAppendedFrom === lastLinkScan.text) ||
      markdown.startsWith(lastLinkScan.text)
    ) {
      let completedInline = lastLinkScan.completedInline;
      let completedAngle = lastLinkScan.completedAngle;
      let completedBare = lastLinkScan.completedBare;
      let completedChanged = false;
      if (completeEnd > lastLinkScan.completeEnd) {
        const addedInline: string[] = [];
        const addedAngle: string[] = [];
        const addedBare: string[] = [];
        if (
          scanChunkLinks(
            markdown.slice(lastLinkScan.completeEnd, completeEnd),
            addedInline,
            addedAngle,
            addedBare,
          )
        ) {
          const iRes = appendNewToSet(completedInline, addedInline);
          const aRes = appendNewToSet(completedAngle, addedAngle);
          const bRes = appendNewToSet(completedBare, addedBare);
          completedInline = iRes.set;
          completedAngle = aRes.set;
          completedBare = bRes.set;
          completedChanged = iRes.changed || aRes.changed || bRes.changed;
        }
      }
      const tailInline: string[] = [];
      const tailAngle: string[] = [];
      const tailBare: string[] = [];
      const tailHasLinks =
        completeEnd < markdown.length &&
        scanChunkLinks(markdown.slice(completeEnd), tailInline, tailAngle, tailBare);
      const result =
        !completedChanged && !tailHasLinks && !lastLinkScan.tailHadLinks
          ? lastLinkScan.result
          : mergeOrderedUniqueUrls(
              completedInline,
              tailInline,
              completedAngle,
              tailAngle,
              completedBare,
              tailBare,
            );
      lastLinkScan = {
        text: markdown,
        completeEnd,
        completedInline,
        completedAngle,
        completedBare,
        tailHadLinks: tailHasLinks,
        result,
      };
      return result;
    }
  }
  const completedInlineArr: string[] = [];
  const completedAngleArr: string[] = [];
  const completedBareArr: string[] = [];
  if (completeEnd > 0) {
    scanChunkLinks(
      markdown.slice(0, completeEnd),
      completedInlineArr,
      completedAngleArr,
      completedBareArr,
    );
  }
  const completedInline = new Set(completedInlineArr);
  const completedAngle = new Set(completedAngleArr);
  const completedBare = new Set(completedBareArr);
  const tailInline: string[] = [];
  const tailAngle: string[] = [];
  const tailBare: string[] = [];
  const tailHasLinks =
    completeEnd < markdown.length &&
    scanChunkLinks(markdown.slice(completeEnd), tailInline, tailAngle, tailBare);
  const result = mergeOrderedUniqueUrls(
    completedInline,
    tailInline,
    completedAngle,
    tailAngle,
    completedBare,
    tailBare,
  );
  lastLinkScan = {
    text: markdown,
    completeEnd,
    completedInline,
    completedAngle,
    completedBare,
    tailHadLinks: tailHasLinks,
    result,
  };
  return result;
}

/**
 * Stabilizes `fileHrefs` and merges pre-extracted, parsed, and recognized text link URLs into a
 * canonically sorted array whose identity only changes when the actual URL set changes.
 */
export function useHaloStreamingLinkUrls(input: {
  readonly markdown: string;
  readonly parsedLinkUrls: ReadonlyArray<string>;
  readonly textLinkKey: string;
  readonly fileHrefs: ReadonlySet<string>;
  readonly preextract: boolean;
}): {
  readonly linkUrls: ReadonlyArray<string>;
  readonly fileHrefs: ReadonlySet<string>;
} {
  const fileHrefKey = input.fileHrefs.size === 0 ? "" : [...input.fileHrefs].sort().join("\n");
  const stableFileHrefs = useMemo<ReadonlySet<string>>(
    () => (fileHrefKey ? new Set(fileHrefKey.split("\n")) : EMPTY_FILE_HREFS),
    [fileHrefKey],
  );
  const preextractedLinkKey = useMemo(
    () => (input.preextract ? extractStreamingLinkUrls(input.markdown).join("\n") : ""),
    [input.markdown, input.preextract],
  );
  const combinedLinkKey = useMemo(() => {
    const merged = new Set<string>(input.parsedLinkUrls);
    if (preextractedLinkKey) {
      for (const url of preextractedLinkKey.split("\n")) merged.add(url);
    }
    if (input.textLinkKey) {
      for (const url of input.textLinkKey.split("\n")) merged.add(url);
    }
    return merged.size === 0 ? "" : [...merged].sort().join("\n");
  }, [input.parsedLinkUrls, preextractedLinkKey, input.textLinkKey]);
  const linkUrls = useMemo<ReadonlyArray<string>>(
    () => (combinedLinkKey ? combinedLinkKey.split("\n") : EMPTY_URLS),
    [combinedLinkKey],
  );
  return { linkUrls, fileHrefs: stableFileHrefs };
}
