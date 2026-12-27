import { type LegendListRef } from "@legendapp/list/react";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { environmentThreadDetails } from "../../state/threads";
import { act, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const childThreadId = ThreadId.make("review-thread");

function notificationEntry(): TimelineProps["timelineEntries"][number] {
  const item = {
    id: TurnItemId.make("notification-1"),
    threadId: ThreadId.make("thread-1"),
    runId: null,
    type: "notification",
    status: "completed",
    outcome: "completed",
    summary: 'Delegated task "Review" finished',
    source: { kind: "delegated_task", childThreadId, taskIds: [NodeId.make("task-1")] },
    updatedAt: DateTime.makeUnsafe(CREATED_AT),
  };
  return {
    id: "notification-1",
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id: "notification-1",
      createdAt: CREATED_AT,
      label: item.summary,
      tone: "info",
      itemType: "notification",
      structuredPayload: item,
      projectedItem: {
        position: 0,
        visibility: "local",
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      },
    },
  } as unknown as TimelineProps["timelineEntries"][number];
}

describe("Halo delegated task row", () => {
  it("keeps the task card, named for the model, with its result and a click to open it", async () => {
    using _threadOutlineAtom = vi
      .spyOn(environmentThreadDetails, "threadOutlineAtom")
      .mockReturnValue(
        Atom.make({
          projection: {
            subagents: [
              {
                id: NodeId.make("task-1"),
                driver: ProviderDriverKind.make("claudeAgent"),
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-opus-5-5",
                title: "Review",
                status: "completed",
                result: "Final review report",
                childThreadId,
                origin: "provider_native",
                prompt: "Review the change",
                startedAt: DateTime.makeUnsafe(CREATED_AT),
                completedAt: DateTime.makeUnsafe(CREATED_AT),
                updatedAt: DateTime.makeUnsafe(CREATED_AT),
              },
            ],
            turnItems: [],
            visibleTurnItems: [],
          },
        }) as never,
      );
    const onOpenThread = vi.fn();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    await using screen = await render(
      <MessagesTimeline
        isWorking={false}
        listRef={createRef<LegendListRef | null>()}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        routeThreadKey="environment-local:halo-delegated"
        onOpenThread={onOpenThread}
        onForkFromRun={async () => {}}
        supportsConversationRollback={false}
        onRevertToTurnCount={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
        anchorMessageId={null}
        onAnchorReady={() => {}}
        onAnchorSizeChanged={() => {}}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        liveFollowEnabled
        onIsAtEndChange={() => {}}
        timelineEntries={[notificationEntry()]}
      />,
      { container },
    );

    await expect.element(screen.getByText("Claude Opus 5.5 task finished · Review")).toBeVisible();
    // Desktop keeps the card's result preview, which the phone's one-line row leaves out.
    expect(screen.container.textContent).toContain("Final review report");
    const open = screen.getByRole("button", {
      name: "Open Claude Opus 5.5 task finished · Review",
    });
    await act(async () => (open.first().element() as HTMLElement).click());
    expect(onOpenThread).toHaveBeenCalledWith(childThreadId, undefined, "primary");
  });
});

function makeTurnEntries(streamingTailText: string): Entry[] {
  const filler = (label: string) =>
    Array.from({ length: 18 }, (_, i) => `${label} line ${i + 1} with enough content.`).join(
      "\n\n",
    );
  const runId = RunId.make("run-minimap");
  const mk = (id: string, role: "user" | "assistant", text: string, streaming = false): Entry => ({
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming,
    },
  });
  return [
    mk("u-1", "user", "First turn prompt"),
    mk("a-1", "assistant", filler("First reply")),
    mk("u-2", "user", "Second turn prompt"),
    mk("a-2", "assistant", filler("Second reply")),
    mk("u-3", "user", "Third turn prompt"),
    mk("a-3", "assistant", streamingTailText, true),
  ];
}

describe("Halo streaming minimap refresh", () => {
  it("refreshes the minimap when returning to bottom or resizing while streaming without per-frame DOM reads", async () => {
    const listRef = createRef<LegendListRef | null>();
    const routeThreadKey = `environment-local:minimap-stream-${Math.random().toString(36).slice(2)}`;
    const container = document.createElement("div");
    container.style.cssText =
      "height: 360px; width: 1200px; display: flex; flex-direction: column;";

    const baseTimelineProps = (entries: Entry[]): TimelineProps => ({
      isWorking: true,
      listRef,
      latestRun: {
        runId: RunId.make("run-minimap"),
        status: "running",
        startedAt: CREATED_AT,
        completedAt: null,
      },
      turnDiffSummaries: [],
      runs: [],
      routeThreadKey,
      onOpenThread: () => {},
      onForkFromRun: async () => {},
      supportsConversationRollback: false,
      onRevertToTurnCount: () => {},
      isRevertingCheckpoint: false,
      onImageExpand: () => {},
      activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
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
      timelineEntries: entries,
    });

    const initialTail = "Streaming tail paragraph one.\n\nStreaming tail paragraph two.";
    await using screen = await render(
      <MessagesTimeline {...baseTimelineProps(makeTurnEntries(initialTail))} />,
      { container },
    );

    const strips = () => [...container.querySelectorAll<HTMLSpanElement>("[data-minimap-strip]")];
    const nextTurnButton = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Next turn"]');

    // Wait for initial bottom pin and minimap strips to reflect the bottom turn.
    await vi.waitFor(() => {
      const s = strips();
      expect(s).toHaveLength(3);
      expect(s[0]!.dataset.inView).toBe("false");
      expect(s[2]!.dataset.inView).toBe("true");
      expect(nextTurnButton()?.disabled).toBe(true);
    });

    const scrollNode = listRef.current!.getScrollableNode()!;

    // Steady streaming at the bottom must skip per-frame getBoundingClientRect reads on the scroll
    // viewport. Only the initial bottom pin, which can land during the first chunk, may read it once.
    const rectSpy = vi.spyOn(scrollNode, "getBoundingClientRect");
    let tail = initialTail;
    for (const text of ["chunk one", "chunk two", "chunk three", "chunk four"]) {
      tail += `\n\nNew ${text}`;
      await screen.rerender(<MessagesTimeline {...baseTimelineProps(makeTurnEntries(tail))} />);
      await vi.waitFor(() => expect(container.textContent).toContain(text));
    }
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    rectSpy.mockRestore();

    // Scroll up to the first turn while still streaming: minimap moves to turn 1 and enables Next turn.
    await act(async () => {
      scrollNode.scrollTop = 0;
      scrollNode.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      const s = strips();
      expect(s[0]!.dataset.inView).toBe("true");
      expect(s[2]!.dataset.inView).toBe("false");
      expect(nextTurnButton()?.disabled).toBe(false);
    });

    // Return to the bottom while still streaming: minimap must NOT remain stuck on turn 1.
    await act(async () => {
      void listRef.current?.scrollToEnd({ animated: false });
      scrollNode.scrollTop = scrollNode.scrollHeight;
      scrollNode.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      const s = strips();
      expect(s[0]!.dataset.inView).toBe("false");
      expect(s[2]!.dataset.inView).toBe("true");
      expect(nextTurnButton()?.disabled).toBe(true);
    });

    // Grow viewport height dramatically while streaming at the bottom so earlier turns enter view.
    await act(async () => {
      container.style.height = "1600px";
    });
    await vi.waitFor(() => {
      const s = strips();
      expect(s[1]!.dataset.inView).toBe("true");
      expect(s[2]!.dataset.inView).toBe("true");
    });
  });
});
