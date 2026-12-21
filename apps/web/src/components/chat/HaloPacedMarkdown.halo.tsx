import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import type { TimelineEntry } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import {
  createRevealActivityStore,
  useHaloRevealActivityStore,
  useHaloRevealSettled,
  type RevealActivityStore,
} from "./haloRevealActivity.halo";
import {
  advanceRevealState,
  createRevealState,
  EMPTY_LIVE_REVEAL_BASELINE,
  haloRevealProgressCache,
  nextHaloRevealVisitId,
  REVEAL_TICK_MS,
  shouldAnimateLiveMessageReveal,
  syncRevealTarget,
  updateLiveRevealBaseline,
  type LiveRevealBaseline,
  type RevealState,
} from "./haloStreamingReveal.halo";

type ChatMarkdownProps = ComponentProps<typeof ChatMarkdown>;

export interface HaloTimelineRevealContextValue {
  readonly visitId: number | undefined;
  readonly baseline: LiveRevealBaseline | null;
}

const DEFAULT_TIMELINE_REVEAL_CONTEXT: HaloTimelineRevealContextValue = {
  visitId: undefined,
  baseline: null,
};

/** Provides the active timeline visit id and live-reveal baseline for one mounted feed. */
export const HaloTimelineRevealContext = createContext<HaloTimelineRevealContextValue>(
  DEFAULT_TIMELINE_REVEAL_CONTEXT,
);

/**
 * Owns one timeline feed's per-feed reveal activity store, visit generation id, and live-reveal
 * baseline so returning to a chat shows already-loaded replies immediately while same-visit
 * virtualization resumes pacing smoothly.
 */
export function useHaloTimelineReveal(input: {
  readonly threadKey: string;
  readonly detailLive: boolean;
  readonly entries: ReadonlyArray<TimelineEntry>;
}): {
  readonly activity: RevealActivityStore;
  readonly revealContext: HaloTimelineRevealContextValue;
} {
  const [activity] = useState(createRevealActivityStore);
  const [visit, setVisit] = useState(() => ({
    threadKey: input.threadKey,
    detailLive: input.detailLive,
    visitId: nextHaloRevealVisitId(),
  }));
  let activeVisit = visit;
  if (visit.threadKey !== input.threadKey) {
    activeVisit = {
      threadKey: input.threadKey,
      detailLive: input.detailLive,
      visitId: nextHaloRevealVisitId(),
    };
    setVisit(activeVisit);
  } else if (visit.detailLive !== input.detailLive) {
    activeVisit = {
      threadKey: input.threadKey,
      detailLive: input.detailLive,
      visitId: input.detailLive ? nextHaloRevealVisitId() : visit.visitId,
    };
    setVisit(activeVisit);
  }

  const [storedBaseline, setStoredBaseline] = useState<LiveRevealBaseline>(
    EMPTY_LIVE_REVEAL_BASELINE,
  );
  const baseline = updateLiveRevealBaseline(
    storedBaseline,
    input.threadKey,
    () =>
      input.entries.flatMap((entry) =>
        entry.kind === "message"
          ? [
              {
                id: entry.message.id,
                role: entry.message.role,
                createdAt: entry.message.createdAt,
              },
            ]
          : [],
      ),
    undefined,
    input.detailLive,
  );
  if (baseline !== storedBaseline) {
    setStoredBaseline(baseline);
  }

  const visitId = activeVisit.visitId;
  const revealContext: HaloTimelineRevealContextValue = { visitId, baseline };
  return { activity, revealContext };
}

export interface HaloPacedMarkdownProps extends ChatMarkdownProps {
  /** Stable key identifying this reply across virtualization remounts. */
  readonly revealKey: string;
  /** Created timestamp used with the visit baseline to tell live replies from revisited history. */
  readonly messageCreatedAt?: string | undefined;
  /** Explicit override for whether initial text should roll in from word 1. */
  readonly animateInitialReveal?: boolean | undefined;
}

function resolveSameVisitResumeOffset(input: {
  readonly revealKey: string;
  readonly revealVisitId: number | undefined;
  readonly targetLength: number;
}): number | undefined {
  const saved = haloRevealProgressCache.get(input.revealKey);
  if (saved === undefined) return undefined;
  // Only resume a cached offset from the same thread visit (virtualized row recycling).
  // Revisiting a chat shows what has already arrived immediately.
  if (saved.visitId !== input.revealVisitId) return input.targetLength;
  return saved.completed ? input.targetLength : saved.revealedOffset;
}

function initialRevealState(input: {
  readonly revealKey: string;
  readonly revealVisitId: number | undefined;
  readonly text: string;
  readonly streaming: boolean;
  readonly animateInitial: boolean;
  readonly reduceMotion: boolean;
}): RevealState {
  return createRevealState({
    target: input.text,
    streaming: input.streaming,
    animateInitial: input.animateInitial,
    reduceMotion: input.reduceMotion,
    resumeOffset: resolveSameVisitResumeOffset({
      revealKey: input.revealKey,
      revealVisitId: input.revealVisitId,
      targetLength: input.text.length,
    }),
  });
}

/**
 * Wraps `ChatMarkdown` for live streaming replies so chunks roll in smoothly word by word
 * at 30Hz strictly while text remains unrevealed, with zero idle rAF loops.
 */
export function HaloPacedMarkdown({
  revealKey,
  messageCreatedAt,
  animateInitialReveal,
  text,
  isStreaming,
  ...rest
}: HaloPacedMarkdownProps) {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const revealActivity = useHaloRevealActivityStore();
  const timelineReveal = useContext(HaloTimelineRevealContext);
  const revealVisitId = timelineReveal.visitId;
  const streaming = Boolean(isStreaming);

  const animateInitial =
    animateInitialReveal ??
    (streaming && timelineReveal.baseline && rest.streamingId && messageCreatedAt !== undefined
      ? shouldAnimateLiveMessageReveal({
          messageId: rest.streamingId,
          createdAt: messageCreatedAt,
          streaming,
          initialMessageIds: timelineReveal.baseline.initialIds,
          initialLatestCreatedAtMs: timelineReveal.baseline.latestCreatedAtMs,
          threadStartedEmpty: timelineReveal.baseline.threadStartedEmpty,
        })
      : streaming);

  const [entry, setEntry] = useState<{
    readonly key: string;
    readonly visitId: number | undefined;
    readonly state: RevealState;
  }>(() => ({
    key: revealKey,
    visitId: revealVisitId,
    state: initialRevealState({
      revealKey,
      revealVisitId,
      text,
      streaming,
      animateInitial,
      reduceMotion: prefersReducedMotion,
    }),
  }));

  let activeState = entry.state;
  if (entry.key !== revealKey || entry.visitId !== revealVisitId) {
    const nextState = initialRevealState({
      revealKey,
      revealVisitId,
      text,
      streaming,
      animateInitial,
      reduceMotion: prefersReducedMotion,
    });
    activeState = nextState;
    setEntry({ key: revealKey, visitId: revealVisitId, state: nextState });
  } else {
    const synced = syncRevealTarget(entry.state, {
      target: text,
      streaming,
      reduceMotion: prefersReducedMotion,
    });
    if (synced !== entry.state) {
      activeState = synced;
      setEntry({ key: revealKey, visitId: revealVisitId, state: synced });
    }
  }

  const isRevealing =
    !prefersReducedMotion && activeState.revealedOffset < activeState.target.length;
  const isActive = !prefersReducedMotion && (streaming || isRevealing);
  const revealedOffset = activeState.revealedOffset;
  const targetLength = activeState.target.length;

  // Register synchronously before paint so reply actions stay hidden and feed glide arms on frame 1.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers active reveal leaf in per-feed store
  useLayoutEffect(() => {
    if (!isActive) return;
    return revealActivity.start(revealKey);
  }, [isActive, revealActivity, revealKey]);

  // Persist progress with the current visit id so same-visit virtualized row remounts resume
  // without replaying, while revisiting a thread later shows already-loaded text immediately.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists reveal cursor in LRU cache for row recycling
  useEffect(() => {
    if (prefersReducedMotion) return;
    if (streaming || isRevealing || haloRevealProgressCache.has(revealKey)) {
      haloRevealProgressCache.set(revealKey, {
        revealedOffset,
        completed: !streaming && revealedOffset >= targetLength,
        visitId: revealVisitId,
      });
    }
  }, [
    isRevealing,
    prefersReducedMotion,
    revealKey,
    revealVisitId,
    revealedOffset,
    streaming,
    targetLength,
  ]);

  // 30Hz rAF strictly while text remains unrevealed; tears down immediately when caught up.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives timed reveal stepping only while behind target text
  useEffect(() => {
    if (!isRevealing) return;
    let rafId = 0;
    let lastFrameMs = -1;
    let pendingMs = 0;
    const tick = (now: number) => {
      if (lastFrameMs >= 0) pendingMs += Math.max(0, now - lastFrameMs);
      lastFrameMs = now;
      if (pendingMs >= REVEAL_TICK_MS) {
        const dt = pendingMs;
        pendingMs = 0;
        setEntry((current) => {
          if (current.key !== revealKey || current.visitId !== revealVisitId) return current;
          const next = advanceRevealState(current.state, dt);
          return next === current.state ? current : { ...current, state: next };
        });
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isRevealing, revealKey, revealVisitId]);

  const visibleText = isRevealing ? text.slice(0, activeState.revealedOffset) : text;

  return <ChatMarkdown {...rest} text={visibleText} isStreaming={streaming || isRevealing} />;
}

/**
 * Reserves `min-h-6` for a reply's action bar and fades it in over 220ms once streaming
 * and paced reveal settle, preventing vertical jitter at turn completion.
 */
export function HaloRevealedReplyActions({
  revealKey,
  streaming,
  alwaysVisible = false,
  keepSoftlyVisible = false,
  className,
  children,
}: {
  readonly revealKey: string;
  readonly streaming: boolean;
  readonly alwaysVisible?: boolean;
  readonly keepSoftlyVisible?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const settled = useHaloRevealSettled(revealKey);
  const ready = settled && !streaming;

  return (
    <div
      data-halo-reply-actions={ready ? "ready" : "waiting"}
      className={cn(
        "min-h-6 transition-opacity duration-200 motion-reduce:transition-none",
        !ready
          ? "pointer-events-none select-none opacity-0"
          : alwaysVisible
            ? "opacity-100"
            : keepSoftlyVisible
              ? "opacity-65 hover:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100 pointer-coarse:opacity-100"
              : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {ready ? children : null}
    </div>
  );
}
