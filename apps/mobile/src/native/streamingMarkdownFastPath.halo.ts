// Skips 30Hz C++ block collection on pure-prose streaming replies and pre-extracts links
// before the pacer reveals them so markdownStyle does not trigger segment teardowns mid-stream.

import { useMemo } from "react";

const BLOCK_OR_LINK_CANDIDATE_PATTERN =
  /```|~~~|!\[|\]\(|:\/\/|\bwww\.|<https?:\/\/|t3-(?:thread|context|citation):|^\s*\[[^\]]+\]:|(?:^|\n)(?: {4}|\t)(?![-*+]\s|\d+\.\s)\S/im;

const INLINE_LINK_URL_PATTERN =
  /!?\[(?:\\.|[^\]\n])*\]\((?:<([^>\n]+)>|((?:[^()\s\n]|\([^()\s\n]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/gu;

const ANGLE_AUTOLINK_PATTERN = /<((?:https?|file|t3-[a-z0-9-]+):\/\/[^>\s\n]+)>/giu;

const BARE_CUSTOM_SCHEME_PATTERN =
  /(?:^|[\s(>])((?:t3-(?:thread|context|citation)):\/\/[^\s<>()]+)/giu;

const EMPTY_URLS: ReadonlyArray<string> = [];
const EMPTY_FILE_HREFS: ReadonlySet<string> = new Set();

/**
 * False when `markdown` contains no code blocks, images, or link/URL candidates. While false during
 * streaming, omitting `renderers`, `resolveImageSource`, and `onLinksChange` disables
 * `EnrichedMarkdownText`'s synchronous JS C++ `collect()` pass on every reveal tick.
 */
export function markdownNeedsBlockCollection(markdown: string): boolean {
  if (markdown.length === 0) return false;
  return BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown);
}

/**
 * Extracts link target URLs from full incoming markdown before the pacer slices it, so
 * `linkVariants` and `linkPillContent` stay stable as links reveal word by word.
 */
export function extractStreamingLinkUrls(markdown: string): ReadonlyArray<string> {
  if (markdown.length === 0 || !BLOCK_OR_LINK_CANDIDATE_PATTERN.test(markdown)) {
    return EMPTY_URLS;
  }
  const urls = new Set<string>();
  INLINE_LINK_URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_LINK_URL_PATTERN.exec(markdown)) !== null) {
    if (match[0].startsWith("!")) continue;
    const raw = (match[1] ?? match[2])?.trim();
    if (raw) urls.add(raw);
  }
  ANGLE_AUTOLINK_PATTERN.lastIndex = 0;
  while ((match = ANGLE_AUTOLINK_PATTERN.exec(markdown)) !== null) {
    const raw = match[1]?.trim();
    if (raw) urls.add(raw);
  }
  BARE_CUSTOM_SCHEME_PATTERN.lastIndex = 0;
  while ((match = BARE_CUSTOM_SCHEME_PATTERN.exec(markdown)) !== null) {
    const raw = match[1]?.trim().replace(/[.,;:!?]+$/, "");
    if (raw) urls.add(raw);
  }
  return urls.size === 0 ? EMPTY_URLS : [...urls];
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
