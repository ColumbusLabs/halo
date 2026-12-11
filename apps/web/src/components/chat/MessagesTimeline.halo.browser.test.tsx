import { type LegendListRef } from "@legendapp/list/react";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { environmentThreadDetails } from "../../state/threads";
import { act, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;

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
    using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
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
