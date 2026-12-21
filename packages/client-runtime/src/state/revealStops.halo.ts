export interface RevealStop {
  readonly end: number;
  readonly inCode: boolean;
}

const EMPTY_STOPS: ReadonlyArray<RevealStop> = [];
const INLINE_CODE_MAX_LENGTH = 32;
const CODE_CHUNK_LENGTH = 40;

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

interface RevealScan {
  readonly text: string;
  readonly stops: ReadonlyArray<RevealStop>;
  /** The last line whose earlier stops no later text can change. */
  readonly line: {
    readonly start: number;
    readonly stopCount: number;
    readonly fence: Fence | null;
  };
}

// One reply streams at a time, so only its scan is kept.
let lastScan: RevealScan | null = null;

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

function proseWordEnd(text: string, start: number): number {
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
    }
    if (char === "`") {
      const end = inlineCodeEnd(text, index);
      if (end !== -1) {
        index = end;
        continue;
      }
      while (text[index] === "`") index++;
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
  if (lastScan?.text === text) return lastScan.stops;
  const resume = lastScan && text.startsWith(lastScan.text) ? lastScan : null;
  const stops: RevealStop[] = resume ? resume.stops.slice(0, resume.line.stopCount) : [];
  const push = (end: number, inCode: boolean) => {
    const last = stops.at(-1)?.end ?? 0;
    if (end > last) stops.push({ end, inCode });
  };
  let fence: Fence | null = resume?.line.fence ?? null;
  let index = resume?.line.start ?? 0;
  let resumeLine: RevealScan["line"] = resume?.line ?? { start: 0, stopCount: 0, fence: null };
  while (index < text.length) {
    const lineEnd = lineEndOf(text, index);
    const nextLine = Math.min(lineEnd + 1, text.length);
    const line = text.slice(index, lineEnd).replace(/\r$/, "");
    // Outside a fence, a blank line may still join the stop before it.
    if (fence || /[^ \t\r]/.test(line))
      resumeLine = { start: index, stopCount: stops.length, fence };
    if (fence) {
      if (closesFence(line, fence)) {
        push(nextLine, true);
        fence = null;
        index = nextLine;
        continue;
      }
      // Blank code lines go with the line after them.
      if (line.trim().length > 0) {
        let chunkStart = index;
        let cursor = index;
        while (cursor < nextLine) {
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
    while (index < text.length) {
      const wordEnd = isSpace(text.charCodeAt(index)) ? index : proseWordEnd(text, index);
      const end = trailingSpaceEnd(text, wordEnd);
      if (end <= index) {
        index = Math.max(end, index + 1);
        continue;
      }
      push(end, false);
      index = end;
      if (text[end - 1] === "\n") break;
    }
  }
  push(text.length, fence !== null);
  lastScan = { text, stops, line: resumeLine };
  return stops;
}
