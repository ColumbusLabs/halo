import { BrainIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import { TimelineRowActivityCtx, type TimelineWorkEntry } from "./timelineRowContext";

/** True inside a live row whose reasoning is still running. */
export const HaloReasoningRunningContext = createContext(false);

/** The reasoning icon: moving dots while the model thinks, the brain once it has. */
export function HaloReasoningIcon({ className }: { readonly className: string }) {
  return use(HaloReasoningRunningContext) ? (
    <HaloWorkingDots className={className} />
  ) : (
    <BrainIcon className={className} aria-hidden />
  );
}

/** A thought listed in opened live work: dots while its run is still thinking. */
export function HaloLiveReasoningIcon(props: {
  readonly runId: TimelineWorkEntry["runId"];
  readonly children: ReactNode;
}) {
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const running = isWorking && props.runId === latestRunId;
  return (
    <HaloReasoningRunningContext value={running}>
      <span ref={running ? observeVisibleAnimation : undefined} className="flex shrink-0">
        {props.children}
      </span>
    </HaloReasoningRunningContext>
  );
}

/** A live thought's icon outside the work list, which sets no running context of its own. */
export function HaloLiveThoughtIcon(props: {
  readonly active: boolean;
  readonly children: ReactNode;
}) {
  if (!props.active) return props.children;
  return (
    <HaloReasoningRunningContext value={true}>
      <span ref={observeVisibleAnimation} className="flex shrink-0">
        {props.children}
      </span>
    </HaloReasoningRunningContext>
  );
}

/** The sidebar's working status: the dots in the text color around them. */
export function HaloWorkingStatusIcon({ className }: { readonly className: string }) {
  return (
    <span ref={observeVisibleAnimation} className="flex shrink-0 items-center justify-center">
      <HaloWorkingDots className={className} />
    </span>
  );
}

// Negative delays start the wave mid-cycle, so no dot waits for its first dim.
const DOT_DELAYS = ["-1.2s", "-0.9s", "-0.6s"];

/**
 * Three dots dimming in turn. The stepped pulse only repaints between holds, and it pauses with
 * the row's other animations when off screen; reduced motion leaves the dots still.
 */
function HaloWorkingDots({ className }: { readonly className?: string }) {
  return (
    <span
      data-halo-working-dots
      aria-hidden
      className={cn(className, "flex items-center justify-center gap-0.5")}
    >
      {DOT_DELAYS.map((delay) => (
        <span
          key={delay}
          className="size-[3px] shrink-0 rounded-full bg-current motion-safe:animate-status-pulse"
          // Inline, so the class's animation shorthand can't reset it.
          style={{
            animationDelay: delay,
            animationPlayState: "var(--visible-animation-state, paused)",
          }}
        />
      ))}
    </span>
  );
}
