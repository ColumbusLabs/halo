import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { HaloRevealCompleteEvent, HaloRevealConfig } from "react-native-enriched-markdown";
import { haloRevealActivity } from "./revealActivity.halo";
import {
  advanceRevealState,
  applyNativeRevealComplete,
  createNativeRevealSession,
  createRevealState,
  haloRevealProgressCache,
  REVEAL_TICK_MS,
  syncNativeRevealSession,
  syncRevealTarget,
} from "./streamingReveal.halo";

/** Provides the current thread visit/sync generation so returning to a chat skips stale reveal offsets. */
export const HaloRevealVisitContext = createContext<number | undefined>(undefined);

interface RevealInput {
  readonly markdown: string;
  readonly revealKey?: string | undefined;
  readonly animateInitialReveal?: boolean | undefined;
  readonly reduceMotion: boolean;
  readonly streaming?: boolean | undefined;
}

function resolveSameVisitResumeOffset(input: {
  readonly revealKey: string | undefined;
  readonly revealVisitId: number | undefined;
  readonly targetLength: number;
}): number | undefined {
  const saved = input.revealKey ? haloRevealProgressCache.get(input.revealKey) : undefined;
  // Only resume a cached offset from the same thread mount (list virtualization recycling).
  // Returning to a chat later via a notification or tab switch shows what has already arrived.
  const sameVisit = saved !== undefined && saved.visitId === input.revealVisitId;
  if (!sameVisit) return undefined;
  return saved.completed ? input.targetLength : saved.revealedOffset;
}

function initialRevealState(input: {
  readonly revealKey: string | undefined;
  readonly revealVisitId: number | undefined;
  readonly target: string;
  readonly streaming: boolean;
  readonly animateInitial: boolean;
  readonly reduceMotion: boolean;
}) {
  return createRevealState({
    target: input.target,
    streaming: input.streaming,
    animateInitial: input.animateInitial,
    reduceMotion: input.reduceMotion,
    resumeOffset: resolveSameVisitResumeOffset({
      revealKey: input.revealKey,
      revealVisitId: input.revealVisitId,
      targetLength: input.target.length,
    }),
  });
}

export function useNativeMarkdownReveal({
  revealKey,
  animateInitialReveal,
  reduceMotion,
  markdown,
  streaming,
}: RevealInput) {
  const revealVisitId = useContext(HaloRevealVisitContext);
  const fallbackActivityKey = useId();
  const rowKey = revealKey ?? fallbackActivityKey;
  const visitId = revealVisitId ?? 0;
  const streamingNow = streaming === true;

  const input = { target: markdown, streaming: streamingNow, reduceMotion };
  const initialSession = (revision: number) =>
    createNativeRevealSession({
      ...input,
      rowKey,
      visitId,
      animateInitial: animateInitialReveal === true,
      resumeOffset: resolveSameVisitResumeOffset({
        revealKey,
        revealVisitId,
        targetLength: markdown.length,
      }),
      revision,
    });
  const [session, setSession] = useState(() => initialSession(1));
  const synced =
    session.rowKey !== rowKey || session.visitId !== visitId
      ? initialSession(session.revision + 1)
      : syncNativeRevealSession(session, input);
  if (synced !== session) setSession(synced);

  const revealing = !reduceMotion && synced.revealing;
  const complete = !revealing;

  const handleNativeRevealComplete = (event: HaloRevealCompleteEvent) => {
    setSession((prev) => applyNativeRevealComplete(prev, event));
  };

  // Keep scroll smoothing armed and reply actions hidden through both streaming and tail reveal,
  // including brief pauses between server bursts, without staying armed for tool-only runs.
  const activeMotion = !reduceMotion && (streamingNow || revealing);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the reply's actions and the feed's smoother that this leaf is still streaming or revealing
  useLayoutEffect(() => {
    if (!activeMotion) return;
    return haloRevealActivity.start(rowKey);
  }, [activeMotion, rowKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records a live reveal's place outside React so a recycled row resumes it
  useLayoutEffect(() => {
    if (!revealKey || reduceMotion) return;
    if (complete && !streamingNow && !haloRevealProgressCache.has(revealKey)) return;
    haloRevealProgressCache.set(revealKey, {
      revealedOffset: complete ? markdown.length : synced.initialOffset,
      completed: complete && !streamingNow,
      visitId: revealVisitId,
    });
  }, [
    revealKey,
    revealVisitId,
    reduceMotion,
    complete,
    streamingNow,
    markdown.length,
    synced.initialOffset,
  ]);

  const haloRevealConfig = useMemo<HaloRevealConfig | undefined>(() => {
    if (!synced.nativeEnabled) return undefined;
    return {
      enabled: true,
      rowKey: synced.rowKey,
      visitId: synced.visitId,
      revision: synced.revision,
      initialOffset: synced.initialOffset,
      streaming: synced.streaming,
      reduceMotion: synced.reduceMotion,
      stops: synced.stops,
    };
  }, [
    synced.nativeEnabled,
    synced.rowKey,
    synced.visitId,
    synced.revision,
    synced.initialOffset,
    synced.streaming,
    synced.reduceMotion,
    synced.stops,
  ]);

  return { revealing, haloRevealConfig, handleNativeRevealComplete };
}

export function useJsMarkdownReveal({
  revealKey,
  animateInitialReveal,
  reduceMotion,
  markdown,
  streaming,
}: RevealInput) {
  const revealVisitId = useContext(HaloRevealVisitContext);
  const streamingNow = streaming === true;
  const input = { target: markdown, streaming: streamingNow, reduceMotion };
  const initialRow = () => ({
    key: revealKey,
    visitId: revealVisitId,
    state: initialRevealState({
      ...input,
      revealKey,
      revealVisitId,
      animateInitial: animateInitialReveal === true,
    }),
  });
  const [stored, setStored] = useState(initialRow);
  const recycled = stored.key !== revealKey || stored.visitId !== revealVisitId;
  const reveal = recycled ? initialRow().state : syncRevealTarget(stored.state, input);
  if (recycled || reveal !== stored.state) {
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
        if (current.key !== revealKey || current.visitId !== revealVisitId) return current;
        const next = advanceRevealState(current.state, dt);
        return next === current.state ? current : { ...current, state: next };
      });
    };
    clock.frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(clock.frame);
  }, [revealing, revealKey, revealVisitId]);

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
  useLayoutEffect(() => {
    if (!revealKey || reduceMotion) return;
    if (complete && !haloRevealProgressCache.has(revealKey)) return;
    haloRevealProgressCache.set(revealKey, {
      revealedOffset,
      completed: complete && !streamingNow,
      visitId: revealVisitId,
    });
  }, [revealKey, revealVisitId, reduceMotion, revealedOffset, complete, streamingNow]);

  const displayedMarkdown = complete ? markdown : markdown.slice(0, revealedOffset);
  return { revealing, displayedMarkdown };
}
