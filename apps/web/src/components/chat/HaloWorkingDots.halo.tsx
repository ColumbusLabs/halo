import { EllipsisIcon } from "lucide-react";
import {
  createContext,
  use,
  useState,
  type Context,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import "./haloWorkingDots.halo.css";
import { TimelineRowActivityCtx, type TimelineWorkEntry } from "./timelineRowContext";

const HALO_DOTS_PERIOD_SECONDS = 416 / 60;
const DOT_INDICES = [0, 1, 2, 3] as const;

function currentDotsPhaseDelay(): string {
  const seconds = (Date.now() / 1000) % HALO_DOTS_PERIOD_SECONDS;
  return `${(-seconds).toFixed(3)}s`;
}

/** True inside a live row whose reasoning is still running. */
const HaloReasoningRunningContext = createContext(false);

/** Model/provider accent tint for active 4-dot working indicators inside a thread timeline. */
export const HaloLiveAccentColorContext = createContext<string | undefined>(undefined);

/** Composes an existing context provider with Halo's live accent so upstream JSX keeps its indentation. */
export function HaloLiveAccentProvider<T>({
  as: Outer,
  value,
  accentColor,
  children,
}: {
  readonly as: Context<T>;
  readonly value: T;
  readonly accentColor: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Outer value={value}>
      <HaloLiveAccentColorContext value={accentColor}>{children}</HaloLiveAccentColorContext>
    </Outer>
  );
}

/** Wraps live activity content with Halo's reasoning-running context without adding JSX depth upstream. */
export function HaloLiveActivityBox({
  animated,
  ref,
  className,
  children,
}: {
  readonly animated: boolean;
  readonly ref?: Ref<HTMLDivElement> | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div ref={ref} className={className}>
      <HaloReasoningRunningContext value={animated}>{children}</HaloReasoningRunningContext>
    </div>
  );
}

/** The reasoning icon: moving dots while the model thinks, an ellipsis when idle or done. */
export function HaloReasoningIcon({ className }: { readonly className: string }) {
  return use(HaloReasoningRunningContext) ? (
    <HaloWorkingDots className={className} />
  ) : (
    <EllipsisIcon className={className} aria-hidden />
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
  readonly className?: string;
  readonly children: ReactNode;
}) {
  if (!props.active) {
    return props.className ? (
      <span className={props.className}>{props.children}</span>
    ) : (
      props.children
    );
  }
  return (
    <HaloReasoningRunningContext value={true}>
      <span ref={observeVisibleAnimation} className={props.className ?? "flex shrink-0"}>
        {props.children}
      </span>
    </HaloReasoningRunningContext>
  );
}

/** Supply a status label only when the dots stand alone. */
export function HaloWorkingStatusIcon({
  className,
  color,
  label,
}: {
  readonly className: string;
  readonly color?: string | undefined;
  readonly label?: string;
}) {
  return (
    <span
      ref={observeVisibleAnimation}
      role={label ? "status" : undefined}
      aria-label={label}
      className="flex shrink-0 items-center justify-center"
    >
      <HaloWorkingDots className={className} color={color} />
    </span>
  );
}

/**
 * Four dots that pulse, split into a square whose corners swap, gather, and turn into a tilting
 * ring, matching iOS's HaloLiveDotsView. Phase-locked across indicators via negative animation-delay,
 * paused when off screen via `--visible-animation-state`, and static under Reduce Motion.
 */
export function HaloWorkingDots({
  className,
  color,
}: {
  readonly className?: string;
  readonly color?: string | undefined;
}) {
  const contextColor = use(HaloLiveAccentColorContext);
  const dotColor = color ?? contextColor;
  const [phaseDelay] = useState(currentDotsPhaseDelay);
  const rootStyle = { "--halo-dots-delay": phaseDelay } as CSSProperties;

  return (
    <span
      data-halo-working-dots
      aria-hidden
      style={rootStyle}
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center opacity-100 light:brightness-100",
        className,
      )}
    >
      <span className="relative block size-full shrink-0">
        {DOT_INDICES.map((index) => (
          <span
            key={index}
            data-halo-dot={index}
            className={cn(dotColor === undefined && "bg-info")}
            style={dotColor === undefined ? undefined : { backgroundColor: dotColor }}
          />
        ))}
      </span>
    </span>
  );
}
