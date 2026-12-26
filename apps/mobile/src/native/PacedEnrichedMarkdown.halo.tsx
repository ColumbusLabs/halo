import type { ComponentProps } from "react";
import { Platform } from "react-native";
import { EnrichedMarkdownText } from "react-native-enriched-markdown";
import { markdownNeedsBlockCollection } from "./streamingMarkdownFastPath.halo";
import { resolveHaloMarkdownStreamingConfig } from "./streamingReveal.halo";
import { useNativeMarkdownReveal, useJsMarkdownReveal } from "./useMarkdownReveal.halo";
export { HaloRevealVisitContext } from "./useMarkdownReveal.halo";

let cachedNativeMarkdownPacing: boolean | undefined;

export function isHaloNativeMarkdownPacingAvailable(): boolean {
  if (cachedNativeMarkdownPacing !== undefined) return cachedNativeMarkdownPacing;
  cachedNativeMarkdownPacing = false;
  if (Platform.OS !== "ios") return false;
  try {
    const expo = require("expo") as typeof import("expo");
    const module = expo.requireOptionalNativeModule<{
      readonly nativeMarkdownPacing?: boolean;
    }>("HaloNativeControls");
    cachedNativeMarkdownPacing = module?.nativeMarkdownPacing === true;
  } catch {
    cachedNativeMarkdownPacing = false;
  }
  return cachedNativeMarkdownPacing;
}

type PacedEnrichedMarkdownProps = Omit<
  ComponentProps<typeof EnrichedMarkdownText>,
  "markdown" | "streamingConfig" | "haloRevealConfig" | "onHaloRevealComplete"
> & {
  readonly markdown: string;
  /** Keeps a live reveal's place when its list row remounts. */
  readonly revealKey?: string | undefined;
  /** The text arrived while the thread was open, so it rolls in from the start. */
  readonly animateInitialReveal?: boolean | undefined;
  readonly reduceMotion: boolean;
};

function NativePacedEnrichedMarkdown(props: PacedEnrichedMarkdownProps) {
  const {
    revealKey,
    animateInitialReveal,
    reduceMotion,
    markdown,
    streaming,
    onRenderedTextChange,
    onLinksChange,
    renderers,
    resolveImageSource,
    ...nativeProps
  } = props;
  const streamingNow = streaming === true;
  const { revealing, haloRevealConfig, handleNativeRevealComplete } = useNativeMarkdownReveal({
    revealKey,
    animateInitialReveal,
    reduceMotion,
    markdown,
    streaming,
  });
  // Pure-prose streaming replies skip EnrichedMarkdownText's synchronous JS C++ collect() on every
  // reveal update; links in mixed replies are pre-extracted in MobileEnrichedMarkdownText and
  // reconciled via onLinksChange once the reveal settles so markdownStyle never mutates mid-stream.
  const skipCollectionWhileStreaming =
    (streamingNow || revealing) && !markdownNeedsBlockCollection(markdown);

  return (
    <EnrichedMarkdownText
      {...nativeProps}
      markdown={markdown}
      streaming={streamingNow || revealing}
      streamingConfig={resolveHaloMarkdownStreamingConfig(reduceMotion)}
      haloRevealConfig={haloRevealConfig}
      onHaloRevealComplete={haloRevealConfig ? handleNativeRevealComplete : undefined}
      renderers={skipCollectionWhileStreaming ? undefined : renderers}
      resolveImageSource={skipCollectionWhileStreaming ? undefined : resolveImageSource}
      onLinksChange={revealing || skipCollectionWhileStreaming ? undefined : onLinksChange}
      // Read aloud maps the whole reply; it hears the text once the reveal catches up.
      onRenderedTextChange={revealing ? undefined : onRenderedTextChange}
    />
  );
}

function JsPacedEnrichedMarkdown(props: PacedEnrichedMarkdownProps) {
  const {
    revealKey,
    animateInitialReveal,
    reduceMotion,
    markdown,
    streaming,
    onRenderedTextChange,
    onLinksChange,
    renderers,
    resolveImageSource,
    ...nativeProps
  } = props;
  const streamingNow = streaming === true;
  const { revealing, displayedMarkdown } = useJsMarkdownReveal({
    revealKey,
    animateInitialReveal,
    reduceMotion,
    markdown,
    streaming,
  });
  // Pure-prose streaming replies skip EnrichedMarkdownText's synchronous JS C++ collect() on every
  // reveal tick; links in mixed replies are pre-extracted in MobileEnrichedMarkdownText and
  // reconciled via onLinksChange once the reveal settles so markdownStyle never mutates mid-stream.
  const skipCollectionWhileStreaming =
    (streamingNow || revealing) && !markdownNeedsBlockCollection(markdown);

  return (
    <EnrichedMarkdownText
      {...nativeProps}
      markdown={displayedMarkdown}
      streaming={streamingNow || revealing}
      streamingConfig={resolveHaloMarkdownStreamingConfig(reduceMotion)}
      renderers={skipCollectionWhileStreaming ? undefined : renderers}
      resolveImageSource={skipCollectionWhileStreaming ? undefined : resolveImageSource}
      onLinksChange={revealing || skipCollectionWhileStreaming ? undefined : onLinksChange}
      // Read aloud maps the whole reply; it hears the text once the reveal catches up.
      onRenderedTextChange={revealing ? undefined : onRenderedTextChange}
    />
  );
}

/** Reveals streamed markdown word by word; uses native iOS pacing when available, JS fallback otherwise. */
export function PacedEnrichedMarkdown(props: PacedEnrichedMarkdownProps) {
  if (isHaloNativeMarkdownPacingAvailable() && props.flavor === "github") {
    return <NativePacedEnrichedMarkdown {...props} />;
  }
  return <JsPacedEnrichedMarkdown {...props} />;
}
