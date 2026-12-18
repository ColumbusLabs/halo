/** Elastic bottom overscroll distance (in points) required to arm a new chat on iOS. */
export const PULL_NEW_CHAT_THRESHOLD = 96;

export interface PullNewChatScrollMetrics {
  readonly offsetY: number;
  readonly contentHeight: number;
  readonly viewportHeight: number;
  readonly insetTop?: number;
  readonly insetBottom?: number;
}

export interface PullNewChatEligibility {
  readonly ios: boolean;
  readonly focused: boolean;
  readonly ready: boolean;
  readonly hasConversation: boolean;
  readonly keyboardMoving?: boolean;
}

export interface PullNewChatState {
  readonly dragging: boolean;
  readonly startOverscroll: number;
  readonly overscroll: number;
  readonly progress: number;
  readonly armed: boolean;
  readonly triggered: boolean;
}

export type PullNewChatEvent =
  | {
      readonly type: "begin-drag";
      readonly eligible: boolean;
      readonly metrics?: PullNewChatScrollMetrics;
    }
  | {
      readonly type: "scroll";
      readonly eligible: boolean;
      readonly metrics: PullNewChatScrollMetrics;
    }
  | {
      readonly type: "end-drag";
      readonly eligible: boolean;
      readonly metrics?: PullNewChatScrollMetrics;
    }
  | { readonly type: "momentum-begin" }
  | { readonly type: "cancel" }
  | { readonly type: "blur" }
  | { readonly type: "thread-change" };

export interface PullNewChatTransition {
  readonly state: PullNewChatState;
  readonly action: "none" | "open-new-chat";
}

export const INITIAL_PULL_NEW_CHAT_STATE: PullNewChatState = {
  dragging: false,
  startOverscroll: 0,
  overscroll: 0,
  progress: 0,
  armed: false,
  triggered: false,
};

export function isPullNewChatEligible(input: PullNewChatEligibility): boolean {
  return (
    input.ios &&
    input.focused &&
    input.ready &&
    input.hasConversation &&
    input.keyboardMoving !== true
  );
}

/**
 * Resting bottom `contentOffset.y` of a UIScrollView, including short feeds whose content
 * rests at `-insetTop` rather than filling the viewport.
 */
export function computePullNewChatRestOffset(
  metrics: Pick<
    PullNewChatScrollMetrics,
    "contentHeight" | "viewportHeight" | "insetTop" | "insetBottom"
  >,
): number {
  const insetTop = metrics.insetTop ?? 0;
  const insetBottom = metrics.insetBottom ?? 0;
  if (
    !Number.isFinite(metrics.contentHeight) ||
    !Number.isFinite(metrics.viewportHeight) ||
    !Number.isFinite(insetTop) ||
    !Number.isFinite(insetBottom) ||
    metrics.viewportHeight <= 0 ||
    metrics.contentHeight < 0
  ) {
    return 0;
  }
  const rest = Math.max(-insetTop, metrics.contentHeight - metrics.viewportHeight + insetBottom);
  return rest === 0 ? 0 : rest;
}

/** True upward elastic pull past the bottom resting offset, in points. */
export function computePullNewChatOverscroll(metrics: PullNewChatScrollMetrics): number {
  const insetTop = metrics.insetTop ?? 0;
  const insetBottom = metrics.insetBottom ?? 0;
  if (
    !Number.isFinite(metrics.offsetY) ||
    !Number.isFinite(metrics.contentHeight) ||
    !Number.isFinite(metrics.viewportHeight) ||
    !Number.isFinite(insetTop) ||
    !Number.isFinite(insetBottom) ||
    metrics.viewportHeight <= 0 ||
    metrics.contentHeight < 0
  ) {
    return 0;
  }
  const restOffset = Math.max(
    -insetTop,
    metrics.contentHeight - metrics.viewportHeight + insetBottom,
  );
  return Math.max(0, metrics.offsetY - restOffset);
}

function resolveThreshold(threshold: number): number {
  return Number.isFinite(threshold) && threshold > 0 ? threshold : PULL_NEW_CHAT_THRESHOLD;
}

export function transitionPullNewChat(
  state: PullNewChatState,
  event: PullNewChatEvent,
  threshold = PULL_NEW_CHAT_THRESHOLD,
): PullNewChatTransition {
  const safeThreshold = resolveThreshold(threshold);

  switch (event.type) {
    case "blur":
    case "cancel":
    case "thread-change":
    case "momentum-begin":
      return { state: INITIAL_PULL_NEW_CHAT_STATE, action: "none" };

    case "begin-drag": {
      if (!event.eligible) {
        return { state: INITIAL_PULL_NEW_CHAT_STATE, action: "none" };
      }
      // Duplicate begin-drag during an active drag keeps the in-flight gesture intact.
      if (state.dragging) {
        return { state, action: "none" };
      }
      const startOverscroll = event.metrics ? computePullNewChatOverscroll(event.metrics) : 0;
      return {
        state: {
          dragging: true,
          startOverscroll,
          overscroll: 0,
          progress: 0,
          armed: false,
          triggered: false,
        },
        action: "none",
      };
    }

    case "scroll": {
      if (!state.dragging || !event.eligible || state.triggered) {
        return { state: INITIAL_PULL_NEW_CHAT_STATE, action: "none" };
      }
      const rawOverscroll = computePullNewChatOverscroll(event.metrics);
      const startOverscroll = Math.min(state.startOverscroll, rawOverscroll);
      const overscroll = Math.max(0, rawOverscroll - startOverscroll);
      const progress = Math.min(1, overscroll / safeThreshold);
      return {
        state: {
          dragging: true,
          startOverscroll,
          overscroll,
          progress,
          armed: overscroll >= safeThreshold,
          triggered: false,
        },
        action: "none",
      };
    }

    case "end-drag": {
      if (!state.dragging || state.triggered) {
        return {
          state: state.triggered
            ? { ...INITIAL_PULL_NEW_CHAT_STATE, triggered: true }
            : INITIAL_PULL_NEW_CHAT_STATE,
          action: "none",
        };
      }
      if (!event.eligible) {
        return { state: INITIAL_PULL_NEW_CHAT_STATE, action: "none" };
      }
      let armedAtRelease = state.armed;
      if (event.metrics) {
        const rawOverscroll = computePullNewChatOverscroll(event.metrics);
        const startOverscroll = Math.min(state.startOverscroll, rawOverscroll);
        const overscroll = Math.max(0, rawOverscroll - startOverscroll);
        armedAtRelease = overscroll >= safeThreshold;
      }
      if (armedAtRelease) {
        return {
          state: { ...INITIAL_PULL_NEW_CHAT_STATE, triggered: true },
          action: "open-new-chat",
        };
      }
      return { state: INITIAL_PULL_NEW_CHAT_STATE, action: "none" };
    }
  }
}
