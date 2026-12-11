import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { type ComponentProps, createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { HaloLiveThoughtIcon, HaloWorkingStatusIcon } from "./HaloWorkingDots.halo";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const RUN_ID = RunId.make("run-1");

const userMessage: Entry = {
  id: "entry-user",
  kind: "message",
  createdAt: CREATED_AT,
  message: {
    id: MessageId.make("user"),
    role: "user",
    text: "Fix the header",
    runId: RUN_ID,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    streaming: false,
  },
};

const reasoning = (toolLifecycleStatus: "inProgress" | "completed"): Entry =>
  ({
    id: "reasoning",
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id: "reasoning",
      createdAt: CREATED_AT,
      runId: RUN_ID,
      itemType: "reasoning",
      tone: "thinking",
      label: "Thinking",
      detail: "Checking how the header lays out",
      toolLifecycleStatus,
    },
  }) as Entry;

async function renderTimeline(entries: ReadonlyArray<Entry>, isWorking: boolean) {
  const container = document.createElement("div");
  container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(
    <MessagesTimeline
      isWorking={isWorking}
      listRef={createRef<LegendListRef | null>()}
      latestRun={
        isWorking
          ? { runId: RUN_ID, status: "running", startedAt: CREATED_AT, completedAt: null }
          : null
      }
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey={`environment-local:thread-${Math.random().toString(36).slice(2)}`}
      onOpenThread={() => {}}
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
      timelineEntries={entries as Entry[]}
    />,
    { container },
  );
  return Object.assign(screen, {
    dots: () => container.querySelector<HTMLElement>("[data-halo-working-dots]"),
    brain: () => container.querySelector(".lucide-brain"),
    text: () => container.textContent ?? "",
  });
}

it("shows moving dots on the thinking row while the model works", async () => {
  await using screen = await renderTimeline([userMessage], true);

  await vi.waitFor(() => expect(screen.text()).toContain("Thinking"));
  const dots = screen.dots()!;
  expect(dots.children).toHaveLength(3);
  expect(screen.brain()).toBeNull();
  // The row is on screen, so its pause variable lets the dots run.
  await vi.waitFor(() => {
    const style = getComputedStyle(dots.firstElementChild!);
    expect(style.animationName).toBe("status-pulse");
    expect(style.animationPlayState).toBe("running");
  });
});

it("moves the dots while a thought is streaming and shows the brain once it is done", async () => {
  {
    await using live = await renderTimeline([userMessage, reasoning("inProgress")], true);
    await vi.waitFor(() => expect(live.dots()).not.toBeNull());
  }

  await using settled = await renderTimeline([userMessage, reasoning("completed")], false);

  // A settled turn folds; opening it lists the finished thought.
  await settled.getByRole("button", { name: /^Worked for/ }).click();
  await vi.waitFor(() => expect(settled.brain()).not.toBeNull());
  expect(settled.dots()).toBeNull();
});

it("keeps the dots on a streaming thought when the live work is opened", async () => {
  const command = {
    id: "command",
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id: "command",
      createdAt: CREATED_AT,
      runId: RUN_ID,
      itemType: "command_execution",
      tone: "tool",
      label: "Ran command",
      command: "bun test",
      toolLifecycleStatus: "completed",
    },
  } as Entry;
  await using screen = await renderTimeline([userMessage, command, reasoning("inProgress")], true);

  await screen.getByRole("button", { name: /^Checking how the header lays out/ }).click();
  const thought = () =>
    screen.container.querySelector<HTMLElement>('[data-work-entry-id="reasoning"]');
  await vi.waitFor(() => expect(thought()).not.toBeNull());
  expect(thought()!.querySelector("[data-halo-working-dots]")).not.toBeNull();
  expect(thought()!.querySelector(".lucide-brain")).toBeNull();
});

it.each([
  { active: true, dots: true },
  { active: false, dots: false },
])("shows dots over a live thought line only while active=$active", async ({ active, dots }) => {
  await using screen = await render(
    <HaloLiveThoughtIcon active={active}>
      <ToolActivityIconView icon={undefined} fallbackName="brain" className="size-4" muted />
    </HaloLiveThoughtIcon>,
  );

  await vi.waitFor(() => {
    expect(screen.container.querySelector("[data-halo-working-dots]") !== null).toBe(dots);
    expect(screen.container.querySelector(".lucide-brain") !== null).toBe(!dots);
  });
});

it("draws the sidebar's working status as dots", async () => {
  await using screen = await render(<HaloWorkingStatusIcon className="size-3" />);

  expect(screen.container.querySelector("[data-halo-working-dots]")).not.toBeNull();
});
