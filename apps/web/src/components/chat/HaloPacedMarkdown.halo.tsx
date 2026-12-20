import { useEffect, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { haloRevealActivity, useHaloRevealSettled } from "./haloRevealActivity.halo";
import {
  advanceRevealState,
  createRevealState,
  haloRevealProgressCache,
  REVEAL_TICK_MS,
  syncRevealTarget,
  type RevealState,
} from "./haloStreamingReveal.halo";

type ChatMarkdownProps = ComponentProps<typeof ChatMarkdown>;

export interface HaloPacedMarkdownProps extends ChatMarkdownProps {
  /** Stable key identifying this reply across virtualization remounts. */
  readonly revealKey: string;
}

function initialRevealState(
  revealKey: string,
  text: string,
  streaming: boolean,
  reduceMotion: boolean,
): RevealState {
  const cached = haloRevealProgressCache.get(revealKey);
  if (cached) {
    return createRevealState({
      target: text,
      streaming,
      animateInitial: false,
      reduceMotion,
      resumeOffset: cached.completed ? text.length : cached.revealedOffset,
    });
  }
  return createRevealState({
    target: text,
    streaming,
    animateInitial: streaming,
    reduceMotion,
  });
}

/**
 * Wraps `ChatMarkdown` for live streaming replies so chunks roll in smoothly word by word
 * at 30Hz strictly while text remains unrevealed, with zero idle rAF loops.
 */
export function HaloPacedMarkdown({
  revealKey,
  text,
  isStreaming,
  ...rest
}: HaloPacedMarkdownProps) {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const streaming = Boolean(isStreaming);

  const [entry, setEntry] = useState<{
    readonly key: string;
    readonly state: RevealState;
  }>(() => ({
    key: revealKey,
    state: initialRevealState(revealKey, text, streaming, prefersReducedMotion),
  }));

  let activeState = entry.state;
  if (entry.key !== revealKey) {
    const nextState = initialRevealState(revealKey, text, streaming, prefersReducedMotion);
    activeState = nextState;
    setEntry({ key: revealKey, state: nextState });
  } else {
    const synced = syncRevealTarget(entry.state, {
      target: text,
      streaming,
      reduceMotion: prefersReducedMotion,
    });
    if (synced !== entry.state) {
      activeState = synced;
      setEntry({ key: revealKey, state: synced });
    }
  }

  const isRevealing =
    !prefersReducedMotion && activeState.revealedOffset < activeState.target.length;
  const isActive = !prefersReducedMotion && (streaming || isRevealing);
  const revealedOffset = activeState.revealedOffset;
  const targetLength = activeState.target.length;

  // Register synchronously before paint so reply actions stay hidden and feed glide arms on frame 1.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers active reveal leaf in external store
  useLayoutEffect(() => {
    if (!isActive) return;
    return haloRevealActivity.start(revealKey);
  }, [isActive, revealKey]);

  // Persist progress so virtualized row remounts resume rather than replaying from word 1.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists reveal cursor in LRU cache for row recycling
  useEffect(() => {
    if (streaming || isRevealing || haloRevealProgressCache.has(revealKey)) {
      haloRevealProgressCache.set(revealKey, {
        revealedOffset,
        completed: !streaming && revealedOffset >= targetLength,
      });
    }
  }, [isRevealing, revealKey, revealedOffset, streaming, targetLength]);

  // 30Hz rAF strictly while text remains unrevealed; tears down immediately when caught up.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives timed reveal stepping only while behind target text
  useEffect(() => {
    if (!isRevealing) return;
    let rafId = 0;
    let lastStepMs = performance.now();
    const tick = (now: number) => {
      const dt = now - lastStepMs;
      if (dt >= REVEAL_TICK_MS) {
        lastStepMs = now;
        setEntry((current) => {
          if (current.key !== revealKey) return current;
          const next = advanceRevealState(current.state, dt);
          return next === current.state ? current : { key: current.key, state: next };
        });
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isRevealing, revealKey]);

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
