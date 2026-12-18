import { describe, expect, it } from "vite-plus/test";

import {
  computePullNewChatOverscroll,
  computePullNewChatRestOffset,
  INITIAL_PULL_NEW_CHAT_STATE,
  isPullNewChatEligible,
  PULL_NEW_CHAT_THRESHOLD,
  type PullNewChatScrollMetrics,
  transitionPullNewChat,
} from "./pullNewChat.halo";

const LONG_FEED_BASE = {
  contentHeight: 2_000,
  viewportHeight: 800,
  insetTop: 116,
  insetBottom: 120,
} as const;
// max(-116, 2000 - 800 + 120) = 1320
const LONG_FEED_REST = 1_320;

const SHORT_FEED_WITH_TOP_INSET = {
  contentHeight: 220,
  viewportHeight: 800,
  insetTop: 116,
  insetBottom: 120,
} as const;
// max(-116, 220 - 800 + 120) = max(-116, -460) = -116
const SHORT_FEED_REST = -116;

const SHORT_FEED_NO_TOP_INSET = {
  contentHeight: 220,
  viewportHeight: 800,
  insetTop: 0,
  insetBottom: 120,
} as const;
// max(0, 220 - 800 + 120) = 0

function metricsAt(
  base: Omit<PullNewChatScrollMetrics, "offsetY">,
  offsetY: number,
): PullNewChatScrollMetrics {
  return { ...base, offsetY };
}

describe("computePullNewChatOverscroll", () => {
  it("computes true bottom overscroll for long feeds with top and bottom insets", () => {
    expect(computePullNewChatRestOffset(LONG_FEED_BASE)).toBe(LONG_FEED_REST);
    expect(computePullNewChatOverscroll(metricsAt(LONG_FEED_BASE, 900))).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(LONG_FEED_BASE, LONG_FEED_REST))).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 48))).toBe(48);
    expect(
      computePullNewChatOverscroll(
        metricsAt(LONG_FEED_BASE, LONG_FEED_REST + PULL_NEW_CHAT_THRESHOLD),
      ),
    ).toBe(PULL_NEW_CHAT_THRESHOLD);
  });

  it("accounts for large bottom insets such as an open keyboard", () => {
    const withKeyboard = { ...LONG_FEED_BASE, insetBottom: 420 };
    // max(-116, 2000 - 800 + 420) = 1620
    expect(computePullNewChatRestOffset(withKeyboard)).toBe(1_620);
    expect(computePullNewChatOverscroll(metricsAt(withKeyboard, 1_620))).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(withKeyboard, 1_716))).toBe(96);
  });

  it("computes true bottom overscroll for short feeds with native top inset", () => {
    expect(computePullNewChatRestOffset(SHORT_FEED_WITH_TOP_INSET)).toBe(SHORT_FEED_REST);
    // Resting at -116 has zero overscroll; pulling down past top (-180) is also zero bottom overscroll.
    expect(
      computePullNewChatOverscroll(metricsAt(SHORT_FEED_WITH_TOP_INSET, SHORT_FEED_REST)),
    ).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(SHORT_FEED_WITH_TOP_INSET, -180))).toBe(0);
    // Pulling upward 96pt from -116 lands at -20 (still negative, yet full 96pt true overscroll).
    expect(
      computePullNewChatOverscroll(
        metricsAt(SHORT_FEED_WITH_TOP_INSET, SHORT_FEED_REST + PULL_NEW_CHAT_THRESHOLD),
      ),
    ).toBe(96);
  });

  it("computes true bottom overscroll for short feeds without top inset", () => {
    expect(computePullNewChatRestOffset(SHORT_FEED_NO_TOP_INSET)).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(SHORT_FEED_NO_TOP_INSET, 0))).toBe(0);
    expect(computePullNewChatOverscroll(metricsAt(SHORT_FEED_NO_TOP_INSET, 96))).toBe(96);
  });

  it("returns zero for invalid or zero-height viewport metrics", () => {
    expect(
      computePullNewChatOverscroll({
        offsetY: 120,
        contentHeight: 500,
        viewportHeight: 0,
        insetTop: 0,
        insetBottom: 0,
      }),
    ).toBe(0);
    expect(
      computePullNewChatOverscroll({
        offsetY: Number.NaN,
        contentHeight: 500,
        viewportHeight: 800,
      }),
    ).toBe(0);
    expect(
      computePullNewChatOverscroll({
        offsetY: 120,
        contentHeight: -10,
        viewportHeight: 800,
      }),
    ).toBe(0);
  });
});

describe("isPullNewChatEligible", () => {
  it("requires iOS, focused, ready, nonempty conversation, and no keyboard movement", () => {
    const base = {
      ios: true,
      focused: true,
      ready: true,
      hasConversation: true,
      keyboardMoving: false,
    };
    expect(isPullNewChatEligible(base)).toBe(true);
    expect(isPullNewChatEligible({ ...base, ios: false })).toBe(false);
    expect(isPullNewChatEligible({ ...base, focused: false })).toBe(false);
    expect(isPullNewChatEligible({ ...base, ready: false })).toBe(false);
    expect(isPullNewChatEligible({ ...base, hasConversation: false })).toBe(false);
    expect(isPullNewChatEligible({ ...base, keyboardMoving: true })).toBe(false);
  });
});

describe("transitionPullNewChat", () => {
  it("tracks progress up to 96pt and opens once when released while armed on a long feed", () => {
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
    });
    expect(state.dragging).toBe(true);
    expect(state.armed).toBe(false);

    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 48),
    }));
    expect(state.overscroll).toBe(48);
    expect(state.progress).toBeCloseTo(0.5);
    expect(state.armed).toBe(false);

    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 95.5),
    }));
    expect(state.armed).toBe(false);

    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 112),
    }));
    expect(state.overscroll).toBe(112);
    expect(state.progress).toBe(1);
    expect(state.armed).toBe(true);

    const released = transitionPullNewChat(state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 112),
    });
    expect(released.action).toBe("open-new-chat");
    expect(released.state.dragging).toBe(false);
    expect(released.state.armed).toBe(false);
    expect(released.state.triggered).toBe(true);
  });

  it("arms and triggers on a short feed with a native top inset", () => {
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(SHORT_FEED_WITH_TOP_INSET, SHORT_FEED_REST),
    });
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(SHORT_FEED_WITH_TOP_INSET, SHORT_FEED_REST + PULL_NEW_CHAT_THRESHOLD),
    }));
    expect(state.overscroll).toBe(PULL_NEW_CHAT_THRESHOLD);
    expect(state.progress).toBe(1);
    expect(state.armed).toBe(true);

    const released = transitionPullNewChat(state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(SHORT_FEED_WITH_TOP_INSET, SHORT_FEED_REST + PULL_NEW_CHAT_THRESHOLD),
    });
    expect(released.action).toBe("open-new-chat");
  });

  it("disarms when the user retreats below the threshold before release", () => {
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
    });
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 104),
    }));
    expect(state.armed).toBe(true);

    // Retreat back to 64pt before releasing.
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 64),
    }));
    expect(state.armed).toBe(false);
    expect(state.progress).toBeCloseTo(64 / PULL_NEW_CHAT_THRESHOLD);

    const released = transitionPullNewChat(state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 64),
    });
    expect(released.action).toBe("none");
    expect(released.state).toEqual(INITIAL_PULL_NEW_CHAT_STATE);
  });

  it("honors a last-frame retreat reported on end-drag even if the prior scroll was armed", () => {
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
    });
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 100),
    }));
    expect(state.armed).toBe(true);

    const released = transitionPullNewChat(state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 50),
    });
    expect(released.action).toBe("none");
    expect(released.state).toEqual(INITIAL_PULL_NEW_CHAT_STATE);
  });

  it("resets on blur, cancel, thread change, and eligibility loss", () => {
    const startArmed = () => {
      const begun = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
        type: "begin-drag",
        eligible: true,
        metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
      }).state;
      return transitionPullNewChat(begun, {
        type: "scroll",
        eligible: true,
        metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 108),
      }).state;
    };

    for (const resetType of ["blur", "cancel", "thread-change", "momentum-begin"] as const) {
      const reset = transitionPullNewChat(startArmed(), { type: resetType });
      expect(reset.action).toBe("none");
      expect(reset.state).toEqual(INITIAL_PULL_NEW_CHAT_STATE);

      const afterEnd = transitionPullNewChat(reset.state, {
        type: "end-drag",
        eligible: true,
        metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 108),
      });
      expect(afterEnd.action).toBe("none");
    }

    // Losing eligibility mid-drag (e.g. keyboard movement starting) resets immediately.
    const keyboardInterrupted = transitionPullNewChat(startArmed(), {
      type: "scroll",
      eligible: false,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 112),
    });
    expect(keyboardInterrupted.action).toBe("none");
    expect(keyboardInterrupted.state).toEqual(INITIAL_PULL_NEW_CHAT_STATE);
  });

  it("handles duplicate begin-drag and duplicate end-drag events without opening twice", () => {
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
    });
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 100),
    }));
    // Duplicate begin-drag during active drag keeps armed progress intact.
    const dupBegin = transitionPullNewChat(state, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 100),
    });
    expect(dupBegin.action).toBe("none");
    expect(dupBegin.state.armed).toBe(true);

    const firstEnd = transitionPullNewChat(dupBegin.state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 100),
    });
    expect(firstEnd.action).toBe("open-new-chat");

    // Duplicate end-drag and post-release bounce scrolls must not re-trigger.
    const secondEnd = transitionPullNewChat(firstEnd.state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 100),
    });
    expect(secondEnd.action).toBe("none");

    const bounceScroll = transitionPullNewChat(secondEnd.state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 104),
    });
    expect(bounceScroll.action).toBe("none");
    expect(bounceScroll.state.armed).toBe(false);

    // A genuinely new drag later can arm and trigger again.
    let nextDrag = transitionPullNewChat(bounceScroll.state, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST),
    }).state;
    nextDrag = transitionPullNewChat(nextDrag, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 96),
    }).state;
    const secondTrigger = transitionPullNewChat(nextDrag, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 96),
    });
    expect(secondTrigger.action).toBe("open-new-chat");
  });

  it("ignores non-user scrolls, momentum overscroll, and catching an active momentum bounce", () => {
    // Programmatic or automatic overscroll without begin-drag never arms.
    const autoScroll = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 140),
    });
    expect(autoScroll.action).toBe("none");
    expect(autoScroll.state).toEqual(INITIAL_PULL_NEW_CHAT_STATE);

    // Flick released mid-feed followed by momentum bouncing past 96pt never triggers.
    let { state } = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, 900),
    });
    ({ state } = transitionPullNewChat(state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, 1_100),
    }));
    const released = transitionPullNewChat(state, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, 1_120),
    });
    expect(released.action).toBe("none");
    const momentum = transitionPullNewChat(released.state, { type: "momentum-begin" });
    const momentumBounce = transitionPullNewChat(momentum.state, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 130),
    });
    expect(momentumBounce.action).toBe("none");
    expect(momentumBounce.state.armed).toBe(false);

    // Touching to catch a momentum bounce already past 96pt and releasing does not trigger.
    const catchBegin = transitionPullNewChat(INITIAL_PULL_NEW_CHAT_STATE, {
      type: "begin-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 110),
    }).state;
    const catchScroll = transitionPullNewChat(catchBegin, {
      type: "scroll",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 110),
    }).state;
    expect(catchScroll.overscroll).toBe(0);
    expect(catchScroll.armed).toBe(false);
    const catchEnd = transitionPullNewChat(catchScroll, {
      type: "end-drag",
      eligible: true,
      metrics: metricsAt(LONG_FEED_BASE, LONG_FEED_REST + 110),
    });
    expect(catchEnd.action).toBe("none");
  });
});
