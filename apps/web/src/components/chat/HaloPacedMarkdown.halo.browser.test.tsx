import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import {
  HaloPacedMarkdown,
  HaloRevealedReplyActions,
  HaloTimelineRevealContext,
} from "./HaloPacedMarkdown.halo";
import { createRevealActivityStore, HaloRevealActivityContext } from "./haloRevealActivity.halo";
import {
  EMPTY_LIVE_REVEAL_BASELINE,
  haloRevealProgressCache,
  nextHaloRevealVisitId,
  updateLiveRevealBaseline,
} from "./haloStreamingReveal.halo";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const RUN_ID = RunId.make("run-reveal-1");
const OLD_TIME = "2026-03-17T19:00:00.000Z";
const LATER_TIME = "2026-03-17T19:05:00.000Z";

function makeMessageEntry(
  id: string,
  role: "user" | "assistant",
  text: string,
  options: { createdAt?: string; streaming?: boolean } = {},
): Entry {
  const createdAt = options.createdAt ?? OLD_TIME;
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: RUN_ID,
      createdAt,
      updatedAt: createdAt,
      streaming: options.streaming ?? false,
    },
  };
}

function makeTimelineProps(
  routeThreadKey: string,
  entries: ReadonlyArray<Entry>,
  isWorking: boolean,
): TimelineProps {
  return {
    isWorking,
    listRef: createRef<LegendListRef | null>(),
    latestRun: isWorking
      ? { runId: RUN_ID, status: "running", startedAt: OLD_TIME, completedAt: null }
      : null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
    timelineEntries: entries as Entry[],
  };
}

describe("HaloPacedMarkdown visit baselines, virtualization, and per-feed scoping", () => {
  it("shows already-loaded replies immediately on revisit and paces only newly streamed text", async () => {
    const threadA = `environment-local:revisit-a-${Math.random().toString(36).slice(2)}`;
    const threadB = `environment-local:revisit-b-${Math.random().toString(36).slice(2)}`;
    const loadedReply =
      "Already loaded paragraph with plenty of words that must appear immediately on revisit";
    const appendedChunk =
      " plus brand new words streaming in after returning to the thread with several extra tokens";

    // Simulate a stale partial cache entry left over from an earlier visit to threadA.
    haloRevealProgressCache.set(`${threadA}:a-1`, {
      revealedOffset: 8,
      completed: false,
      visitId: nextHaloRevealVisitId(),
    });

    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";

    const initialEntries = [
      makeMessageEntry("u-1", "user", "Explain the cache", { createdAt: OLD_TIME }),
      makeMessageEntry("a-1", "assistant", loadedReply, {
        createdAt: OLD_TIME,
        streaming: true,
      }),
    ];

    await using screen = await render(
      <MessagesTimeline {...makeTimelineProps(threadA, initialEntries, true)} />,
      { container },
    );

    // On initial revisit, the entire already-loaded reply is visible immediately (not truncated to offset 8).
    await vi.waitFor(() => {
      expect(container.textContent).toContain(loadedReply);
    });

    // Switch away to threadB, then revisit threadA with a longer streaming reply.
    await screen.rerender(
      <MessagesTimeline
        {...makeTimelineProps(
          threadB,
          [makeMessageEntry("u-b", "user", "Other thread", { createdAt: OLD_TIME })],
          false,
        )}
      />,
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Other thread"));

    const revisitedText = `${loadedReply} and more text received while away`;
    await screen.rerender(
      <MessagesTimeline
        {...makeTimelineProps(
          threadA,
          [
            makeMessageEntry("u-1", "user", "Explain the cache", { createdAt: OLD_TIME }),
            makeMessageEntry("a-1", "assistant", revisitedText, {
              createdAt: OLD_TIME,
              streaming: true,
            }),
          ],
          true,
        )}
      />,
    );

    // Everything already received when returning to threadA shows immediately.
    await vi.waitFor(() => {
      expect(container.textContent).toContain(revisitedText);
    });

    // Now new text arrives while staying in this visit: it starts paced instead of snapping whole,
    // then finishes rolling in.
    const fullStreamedText = `${revisitedText}${appendedChunk}`;
    await screen.rerender(
      <MessagesTimeline
        {...makeTimelineProps(
          threadA,
          [
            makeMessageEntry("u-1", "user", "Explain the cache", { createdAt: OLD_TIME }),
            makeMessageEntry("a-1", "assistant", fullStreamedText, {
              createdAt: OLD_TIME,
              streaming: true,
            }),
          ],
          true,
        )}
      />,
    );

    // Immediately after rerender, already-loaded text stays visible while the tail hasn't snapped in yet.
    expect(container.textContent).toContain(revisitedText);
    expect(container.textContent).not.toContain("extra tokens");

    // Pacing drains the appended chunk to completion.
    await vi.waitFor(() => {
      expect(container.textContent).toContain("extra tokens");
    });
  });

  it("resumes cached reveal progress across same-visit virtualization remounts but skips stale offsets on a new visit", async () => {
    const revealKey = `environment-local:virt-${Math.random().toString(36).slice(2)}:m-1`;
    const visit1 = nextHaloRevealVisitId();
    const visit2 = nextHaloRevealVisitId();
    const text =
      "First second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth";
    const baseline = updateLiveRevealBaseline(
      EMPTY_LIVE_REVEAL_BASELINE,
      "environment-local:virt",
      () => [{ id: "u-0", role: "user", createdAt: OLD_TIME }],
      Date.parse(LATER_TIME),
      true,
    );

    // Seed an in-progress reveal cursor from visit1.
    haloRevealProgressCache.set(revealKey, {
      revealedOffset: "First second third ".length,
      completed: false,
      visitId: visit1,
    });

    using _frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    // Remounting during the SAME visit resumes from offset 19 (paces the rest, does not snap to end).
    await using sameVisit = await render(
      <HaloTimelineRevealContext value={{ visitId: visit1, baseline }}>
        <HaloPacedMarkdown
          revealKey={revealKey}
          streamingId="m-1"
          messageCreatedAt={LATER_TIME}
          cwd={undefined}
          text={text}
          isStreaming
        />
      </HaloTimelineRevealContext>,
    );

    expect(sameVisit.container.textContent).toContain("First second third");
    expect(sameVisit.container.textContent).not.toContain("seventeenth");

    // A resolved link before the cursor must stay whole even before the next reveal frame.
    const linked = text.replace("second", "[resolved title](https://example.com)");
    await sameVisit.rerender(
      <HaloTimelineRevealContext value={{ visitId: visit1, baseline }}>
        <HaloPacedMarkdown revealKey={revealKey} cwd={undefined} text={linked} isStreaming />
      </HaloTimelineRevealContext>,
    );
    expect(sameVisit.container.textContent).toContain("third");
    expect(sameVisit.container.textContent).not.toContain("fourth");

    await sameVisit.rerender(
      <HaloTimelineRevealContext value={{ visitId: visit1, baseline }}>
        <HaloPacedMarkdown
          revealKey={`${revealKey}-other`}
          cwd={undefined}
          text="New"
          isStreaming
        />
      </HaloTimelineRevealContext>,
    );
    expect(haloRevealProgressCache.get(revealKey)).toEqual({
      revealedOffset: linked.indexOf("fourth"),
      completed: false,
      visitId: visit1,
    });

    // Mounting in a NEW visit ignores visit1's stale cursor and shows all already-loaded text immediately.
    await using nextVisit = await render(
      <HaloTimelineRevealContext value={{ visitId: visit2, baseline }}>
        <HaloPacedMarkdown
          revealKey={revealKey}
          streamingId="m-1"
          messageCreatedAt={LATER_TIME}
          cwd={undefined}
          text={text}
          isStreaming
        />
      </HaloTimelineRevealContext>,
    );

    expect(nextVisit.container.textContent).toContain("seventeenth");
  });

  it("scopes reveal activity per feed so a live reveal in one feed does not hold another feed's actions", async () => {
    const sharedKey = `environment-local:shared-${Math.random().toString(36).slice(2)}:m-1`;
    const feedAActivity = createRevealActivityStore();
    const feedBActivity = createRevealActivityStore();

    await using screen = await render(
      <>
        <HaloRevealActivityContext value={feedAActivity}>
          <div data-testid="feed-a">
            <HaloRevealedReplyActions revealKey={sharedKey} streaming={false}>
              <span>Actions A</span>
            </HaloRevealedReplyActions>
          </div>
        </HaloRevealActivityContext>
        <HaloRevealActivityContext value={feedBActivity}>
          <div data-testid="feed-b">
            <HaloRevealedReplyActions revealKey={sharedKey} streaming={false}>
              <span>Actions B</span>
            </HaloRevealedReplyActions>
          </div>
        </HaloRevealActivityContext>
      </>,
    );

    const actionsA = () =>
      screen.getByTestId("feed-a").element().querySelector("[data-halo-reply-actions]")!;
    const actionsB = () =>
      screen.getByTestId("feed-b").element().querySelector("[data-halo-reply-actions]")!;

    expect(actionsA().getAttribute("data-halo-reply-actions")).toBe("ready");
    expect(actionsB().getAttribute("data-halo-reply-actions")).toBe("ready");

    let stopA: (() => void) | null = null;
    await act(async () => {
      stopA = feedAActivity.start(sharedKey);
    });

    expect(actionsA().getAttribute("data-halo-reply-actions")).toBe("waiting");
    expect(actionsB().getAttribute("data-halo-reply-actions")).toBe("ready");

    await act(async () => {
      stopA?.();
    });

    expect(actionsA().getAttribute("data-halo-reply-actions")).toBe("ready");
    expect(actionsB().getAttribute("data-halo-reply-actions")).toBe("ready");
  });
});
