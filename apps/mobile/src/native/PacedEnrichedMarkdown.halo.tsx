import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type ComponentProps,
} from "react";
import { EnrichedMarkdownText } from "react-native-enriched-markdown";

import { haloRevealActivity } from "./revealActivity.halo";
import { markdownNeedsBlockCollection } from "./streamingMarkdownFastPath.halo";
import {
  advanceRevealState,
  createRevealState,
  haloRevealProgressCache,
  resolveHaloMarkdownStreamingConfig,
  REVEAL_TICK_MS,
  syncRevealTarget,
} from "./streamingReveal.halo";

/** Provides the current thread visit/sync generation so returning to a chat skips stale reveal offsets. */
export const HaloRevealVisitContext = createContext<number | undefined>(undefined);

type PacedEnrichedMarkdownProps = Omit<
  ComponentProps<typeof EnrichedMarkdownText>,
  "markdown" | "streamingConfig"
> & {
  readonly markdown: string;
  /** Keeps a live reveal's place when its list row remounts. */
  readonly revealKey?: string | undefined;
  /** The text arrived while the thread was open, so it rolls in from the start. */
  readonly animateInitialReveal?: boolean | undefined;
  readonly reduceMotion: boolean;
};

function initialRevealState(input: {
  readonly revealKey: string | undefined;
  readonly revealVisitId: number | undefined;
  readonly target: string;
  readonly streaming: boolean;
  readonly animateInitial: boolean;
  readonly reduceMotion: boolean;
}) {
  const saved = input.revealKey ? haloRevealProgressCache.get(input.revealKey) : undefined;
  // Only resume a cached offset from the same thread mount (list virtualization recycling).
  // Returning to a chat later via a notification or tab switch shows what has already arrived.
  const sameVisit = saved !== undefined && saved.visitId === input.revealVisitId;
  return createRevealState({
    target: input.target,
    streaming: input.streaming,
    animateInitial: input.animateInitial,
    reduceMotion: input.reduceMotion,
    resumeOffset: sameVisit
      ? saved.completed
        ? input.target.length
        : saved.revealedOffset
      : undefined,
  });
}

/** Reveals streamed markdown word by word; only this leaf re-renders on a reveal tick. */
export function PacedEnrichedMarkdown(props: PacedEnrichedMarkdownProps) {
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
  const revealVisitId = useContext(HaloRevealVisitContext);
  const streamingNow = streaming === true;
  const [stored, setStored] = useState(() => ({
    key: revealKey,
    visitId: revealVisitId,
    state: initialRevealState({
      revealKey,
      revealVisitId,
      target: markdown,
      streaming: streamingNow,
      animateInitial: animateInitialReveal === true,
      reduceMotion,
    }),
  }));
  const reveal =
    stored.key !== revealKey || stored.visitId !== revealVisitId
      ? initialRevealState({
          revealKey,
          revealVisitId,
          target: markdown,
          streaming: streamingNow,
          animateInitial: animateInitialReveal === true,
          reduceMotion,
        })
      : syncRevealTarget(stored.state, {
          target: markdown,
          streaming: streamingNow,
          reduceMotion,
        });
  if (stored.key !== revealKey || stored.visitId !== revealVisitId || reveal !== stored.state) {
    setStored({ key: revealKey, visitId: revealVisitId, state: reveal });
  }
  const revealing = !reduceMotion && reveal.revealedOffset < reveal.target.length;
  const revealedOffset = reveal.revealedOffset;
  const complete = revealedOffset >= markdown.length;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the reveal from display frames and stops once caught up, so an idle reply does no work
  useEffect(() => {
    if (!revealing) return;
    const clock = { frame: 0, last: -1, pending: 0 };
    const tick = (now: number) => {
      clock.frame = requestAnimationFrame(tick);
      // Steps about 30 times a second; a reveal starts with its first words already showing.
      if (clock.last >= 0) clock.pending += now - clock.last;
      clock.last = now;
      if (clock.pending < REVEAL_TICK_MS) return;
      const dt = clock.pending;
      clock.pending = 0;
      setStored((current) => {
        const next = advanceRevealState(current.state, dt);
        return next === current.state ? current : { ...current, state: next };
      });
    };
    clock.frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(clock.frame);
  }, [revealing]);

  const fallbackActivityKey = useId();
  const activityKey = revealKey ?? fallbackActivityKey;
  // Keep scroll smoothing armed and reply actions hidden through both streaming and tail reveal,
  // including brief pauses between server bursts, without staying armed for tool-only runs.
  const activeMotion = !reduceMotion && (streamingNow || revealing);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the reply's actions and the feed's smoother that this leaf is still streaming or revealing
  useLayoutEffect(() => {
    if (!activeMotion) return;
    return haloRevealActivity.start(activityKey);
  }, [activeMotion, activityKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records a live reveal's place outside React so a recycled row resumes it
  useEffect(() => {
    if (!revealKey || reduceMotion) return;
    if (complete && !haloRevealProgressCache.has(revealKey)) return;
    haloRevealProgressCache.set(revealKey, {
      revealedOffset,
      completed: complete && !streamingNow,
      visitId: revealVisitId,
    });
  }, [revealKey, revealVisitId, reduceMotion, revealedOffset, complete, streamingNow]);

  const displayedMarkdown = complete ? markdown : markdown.slice(0, revealedOffset);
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
