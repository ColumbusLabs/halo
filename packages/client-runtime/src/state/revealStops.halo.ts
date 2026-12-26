export interface RevealStop {
  readonly end: number;
  readonly inCode: boolean;
}

const EMPTY_STOPS: ReadonlyArray<RevealStop> = [];
const INLINE_CODE_MAX_LENGTH = 32;
const CODE_CHUNK_LENGTH = 40;
const MAX_SCAN_CACHE_ENTRIES = 8;
// After 3 completed stops on a prose line, openingFence, isTableRow, and STRUCTURAL_PREFIX_PATTERN
// can never change when more characters are appended to the line.
const PROSE_CHECKPOINT_MIN_LINE_STOPS = 3;

// Matches StreamingWords.hpp so each stop fades as the native words it holds.
function isSpace(code: number): boolean {
  return code <= 0x20 || code === 0xa0 || code === 0x2028 || code === 0x2029 || code === 0x3000;
}

function isOwnWord(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0xd840 && code <= 0xd87f) ||
    code === 0xfffc
  );
}

function lineEndOf(text: string, start: number): number {
  const newline = text.indexOf("\n", start);
  return newline === -1 ? text.length : newline;
}

const FENCE_PATTERN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const STRUCTURAL_PREFIX_PATTERN =
  /^[ \t]*(?:>[ \t]*)*(?:(?:#{1,6}|[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;

interface Fence {
  readonly marker: string;
  readonly length: number;
}

interface RevealCheckpoint {
  readonly start: number;
  readonly stopCount: number;
  readonly fence: Fence | null;
  readonly mode: "line" | "prose" | "code";
}

interface RevealScan {
  readonly text: string;
  readonly stops: ReadonlyArray<RevealStop>;
  /** The furthest position whose earlier stops no appended text can change. */
  readonly checkpoint: RevealCheckpoint;
}

// Small LRU cache so concurrent streaming replies do not thrash a single slot.
const scanCache: RevealScan[] = [];

function promoteCacheEntry(index: number): void {
  if (index <= 0) return;
  const entry = scanCache[index]!;
  for (let i = index; i > 0; i--) scanCache[i] = scanCache[i - 1]!;
  scanCache[0] = entry;
}

function storeCacheEntry(scan: RevealScan, replaceIndex: number): void {
  if (replaceIndex >= 0) {
    scanCache[replaceIndex] = scan;
    promoteCacheEntry(replaceIndex);
    return;
  }
  scanCache.unshift(scan);
  if (scanCache.length > MAX_SCAN_CACHE_ENTRIES) {
    scanCache.length = MAX_SCAN_CACHE_ENTRIES;
  }
}

function findPrefixCacheIndex(text: string): number {
  let bestIndex = -1;
  let bestLength = 0;
  for (let i = 0; i < scanCache.length; i++) {
    const candidate = scanCache[i]!.text;
    const len = candidate.length;
    if (len <= bestLength || len > text.length) continue;
    // `slice(0, len) === candidate` hits O(1) pointer equality on appended ConsStrings without
    // flattening the whole rope (unlike `startsWith` / `charCodeAt(len - 1)`), while still
    // verifying exact full-prefix equality on arbitrary strings.
    if (text.slice(0, len) === candidate) {
      bestIndex = i;
      bestLength = len;
    }
  }
  return bestIndex;
}

function openingFence(line: string): Fence | null {
  const match = FENCE_PATTERN.exec(line);
  if (!match) return null;
  const run = match[1]!;
  if (run[0] === "`" && match[2]!.includes("`")) return null;
  return { marker: run[0]!, length: run.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (const char of trimmed) if (char !== fence.marker) return false;
  return true;
}

function lineCanNeverCloseFence(line: string, fence: Fence): boolean {
  const markerCode = fence.marker.charCodeAt(0);
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0d && code !== markerCode) {
      return true;
    }
  }
  return false;
}

function isTableRow(line: string): boolean {
  const trimmed = line.replace(/^[ \t]{0,3}/, "");
  return trimmed.startsWith("|") && !trimmed.startsWith("||");
}

/** Where a `[label](url)` or `![alt](url)` starting at `start` ends, or -1 if it doesn't close on its line. */
function inlineLinkEnd(text: string, start: number): number {
  let index = text[start] === "!" ? start + 1 : start;
  if (text[index] !== "[") return -1;
  let depth = 0;
  for (; index < text.length; index++) {
    const char = text[index];
    if (char === "\n") return -1;
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "[") depth++;
    else if (char === "]" && --depth === 0) break;
  }
  if (text[index] !== "]" || text[index + 1] !== "(") return -1;
  depth = 0;
  for (index += 1; index < text.length; index++) {
    const char = text[index];
    if (char === "\n") return -1;
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index + 1;
  }
  return -1;
}

/** Where a short backtick span starting at `start` closes on its line, or -1. */
function inlineCodeEnd(text: string, start: number): number {
  let run = 0;
  while (text[start + run] === "`") run++;
  const limit = Math.min(lineEndOf(text, start), start + run + INLINE_CODE_MAX_LENGTH + run);
  for (let index = start + run; index < limit; index++) {
    if (text[index] !== "`") continue;
    let closing = 0;
    while (text[index + closing] === "`") closing++;
    if (closing === run && index + closing <= limit) return index + closing;
    index += closing - 1;
  }
  return -1;
}

/** Spaces after a word, through its line break and any blank lines, but not the next line's indent. */
function trailingSpaceEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length && text[index] !== "\n" && isSpace(text.charCodeAt(index))) index++;
  if (text[index] !== "\n") return index;
  index++;
  for (;;) {
    let blank = index;
    while (
      blank < text.length &&
      (text[blank] === " " || text[blank] === "\t" || text[blank] === "\r")
    )
      blank++;
    if (text[blank] !== "\n") return index;
    index = blank + 1;
  }
}

interface ProseLineState {
  unclosedLink: boolean;
  codeBlockUntil: number;
}

function proseWordEnd(text: string, start: number, lineState: ProseLineState): number {
  const first = text.charCodeAt(start);
  if (isOwnWord(first)) {
    const pair = first >= 0xd800 && first <= 0xdbff && start + 1 < text.length;
    return start + (pair ? 2 : 1);
  }
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (isSpace(code) || isOwnWord(code)) break;
    const char = text[index];
    if (char === "[" || (char === "!" && text[index + 1] === "[")) {
      const end = inlineLinkEnd(text, index);
      if (end !== -1) {
        index = end;
        continue;
      }
      lineState.unclosedLink = true;
    }
    if (char === "`") {
      const end = inlineCodeEnd(text, index);
      if (end !== -1) {
        index = end;
        continue;
      }
      let run = 0;
      while (text[index + run] === "`") run++;
      const blockUntil = index + run + INLINE_CODE_MAX_LENGTH + run;
      if (blockUntil > lineState.codeBlockUntil) lineState.codeBlockUntil = blockUntil;
      index += run;
      continue;
    }
    index++;
  }
  return index;
}

/**
 * Where the reveal may stop: after whole words, with line-leading markdown kept on its first word,
 * links, short inline code, and table rows whole, and code fences in faster line-sized chunks.
 */
export function computeRevealStops(text: string): ReadonlyArray<RevealStop> {
  if (text.length === 0) return EMPTY_STOPS;
  for (let i = 0; i < scanCache.length; i++) {
    if (scanCache[i]!.text === text) {
      promoteCacheEntry(i);
      return scanCache[0]!.stops;
    }
  }
  const resumeIndex = findPrefixCacheIndex(text);
  const resume = resumeIndex >= 0 ? scanCache[resumeIndex]! : null;
  const stops: RevealStop[] = resume ? resume.stops.slice(0, resume.checkpoint.stopCount) : [];
  const push = (end: number, inCode: boolean) => {
    const last = stops.at(-1)?.end ?? 0;
    if (end > last) stops.push({ end, inCode });
  };
  let fence: Fence | null = resume?.checkpoint.fence ?? null;
  let index = resume?.checkpoint.start ?? 0;
  let resumeMode: RevealCheckpoint["mode"] = resume?.checkpoint.mode ?? "line";
  let checkpoint: RevealCheckpoint = resume?.checkpoint ?? {
    start: 0,
    stopCount: 0,
    fence: null,
    mode: "line",
  };
  const proseLineState: ProseLineState = { unclosedLink: false, codeBlockUntil: -1 };
  while (index < text.length) {
    const lineEnd = lineEndOf(text, index);
    const nextLine = Math.min(lineEnd + 1, text.length);

    if (resumeMode === "code" && fence) {
      resumeMode = "line";
      let chunkStart = index;
      let cursor = index;
      while (cursor < nextLine) {
        if (chunkStart > index && chunkStart < lineEnd) {
          checkpoint = { start: chunkStart, stopCount: stops.length, fence, mode: "code" };
        }
        while (cursor < nextLine && (text[cursor] === " " || text[cursor] === "\t")) cursor++;
        while (cursor < nextLine && !isSpace(text.charCodeAt(cursor))) cursor++;
        while (cursor < nextLine && isSpace(text.charCodeAt(cursor))) cursor++;
        if (cursor - chunkStart >= CODE_CHUNK_LENGTH || cursor >= nextLine) {
          push(cursor, true);
          chunkStart = cursor;
        }
      }
      index = nextLine;
      continue;
    }

    if (resumeMode === "prose") {
      resumeMode = "line";
      proseLineState.unclosedLink = false;
      proseLineState.codeBlockUntil = -1;
      while (index < text.length) {
        if (!proseLineState.unclosedLink && index > proseLineState.codeBlockUntil) {
          checkpoint = { start: index, stopCount: stops.length, fence: null, mode: "prose" };
        }
        const wordEnd = isSpace(text.charCodeAt(index))
          ? index
          : proseWordEnd(text, index, proseLineState);
        const end = trailingSpaceEnd(text, wordEnd);
        if (end <= index) {
          index = Math.max(end, index + 1);
          continue;
        }
        push(end, false);
        index = end;
        if (text[end - 1] === "\n") break;
      }
      continue;
    }

    const line = text.slice(index, lineEnd).replace(/\r$/, "");
    // Outside a fence, a blank line may still join the stop before it.
    if (fence || /[^ \t\r]/.test(line)) {
      checkpoint = { start: index, stopCount: stops.length, fence, mode: "line" };
    }
    if (fence) {
      if (closesFence(line, fence)) {
        push(nextLine, true);
        fence = null;
        index = nextLine;
        continue;
      }
      // Blank code lines go with the line after them.
      if (line.trim().length > 0) {
        const canCheckpointCode = lineCanNeverCloseFence(line, fence);
        let chunkStart = index;
        let cursor = index;
        while (cursor < nextLine) {
          if (canCheckpointCode && chunkStart > index && chunkStart < lineEnd) {
            checkpoint = { start: chunkStart, stopCount: stops.length, fence, mode: "code" };
          }
          while (cursor < nextLine && (text[cursor] === " " || text[cursor] === "\t")) cursor++;
          while (cursor < nextLine && !isSpace(text.charCodeAt(cursor))) cursor++;
          while (cursor < nextLine && isSpace(text.charCodeAt(cursor))) cursor++;
          if (cursor - chunkStart >= CODE_CHUNK_LENGTH || cursor >= nextLine) {
            push(cursor, true);
            chunkStart = cursor;
          }
        }
      }
      index = nextLine;
      continue;
    }
    const opening = openingFence(line);
    if (opening) {
      // The fence line shows with the first code line.
      fence = opening;
      index = nextLine;
      continue;
    }
    if (isTableRow(line)) {
      push(nextLine, false);
      index = nextLine;
      continue;
    }
    index += STRUCTURAL_PREFIX_PATTERN.exec(line)?.[0].length ?? 0;
    proseLineState.unclosedLink = false;
    proseLineState.codeBlockUntil = -1;
    let lineStops = 0;
    while (index < text.length) {
      if (
        !proseLineState.unclosedLink &&
        lineStops >= PROSE_CHECKPOINT_MIN_LINE_STOPS &&
        index > proseLineState.codeBlockUntil
      ) {
        checkpoint = { start: index, stopCount: stops.length, fence: null, mode: "prose" };
      }
      const wordEnd = isSpace(text.charCodeAt(index))
        ? index
        : proseWordEnd(text, index, proseLineState);
      const end = trailingSpaceEnd(text, wordEnd);
      if (end <= index) {
        index = Math.max(end, index + 1);
        continue;
      }
      push(end, false);
      lineStops++;
      index = end;
      if (text[end - 1] === "\n") break;
    }
  }
  push(text.length, fence !== null);
  storeCacheEntry({ text, stops, checkpoint }, resumeIndex);
  return stops;
}
