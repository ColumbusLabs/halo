import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { type LegendListRef } from "@legendapp/list/react";
import { type ComponentProps, createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import {
  HaloLiveAccentColorContext,
  HaloLiveThoughtIcon,
  HaloWorkingStatusIcon,
} from "./HaloWorkingDots.halo";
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
    ellipsis: () => container.querySelector(".lucide-ellipsis"),
    text: () => container.textContent ?? "",
  });
}

it("shows moving dots on the thinking row while the model works", async () => {
  await using screen = await renderTimeline([userMessage], true);

  await vi.waitFor(() => expect(screen.text()).toContain("Thinking"));
  const dots = screen.dots()!;
  const dotElements = [...dots.querySelectorAll<HTMLElement>("[data-halo-dot]")];
  expect(dotElements).toHaveLength(4);
  expect(screen.brain()).toBeNull();
  await vi.waitFor(() => {
    const style = getComputedStyle(dotElements[0]!);
    expect(style.animationName).toBe("halo-working-dot-0");
    expect(style.animationPlayState).toBe("running");
  });

  window.dispatchEvent(new Event("blur"));
  const blurredStyle = getComputedStyle(dotElements[0]!);
  expect(blurredStyle.animationName).toBe("halo-working-dot-0");
  expect(blurredStyle.animationPlayState).toBe("running");
});

it("moves the dots while a thought is streaming and shows an ellipsis once it is done", async () => {
  {
    await using live = await renderTimeline([userMessage, reasoning("inProgress")], true);
    await vi.waitFor(() => expect(live.dots()).not.toBeNull());
    expect(live.brain()).toBeNull();
  }

  await using settled = await renderTimeline([userMessage, reasoning("completed")], false);

  // A settled reasoning-only turn folds as Thought; opening it lists the finished thought without a brain icon.
  await settled.getByRole("button", { name: /^Thought/ }).click();
  await vi.waitFor(() => expect(settled.ellipsis()).not.toBeNull());
  expect(settled.brain()).toBeNull();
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
    expect(screen.container.querySelector(".lucide-ellipsis") !== null).toBe(!dots);
    expect(screen.container.querySelector(".lucide-brain")).toBeNull();
  });
});

it("draws the sidebar's working status as dots and tints them with the model accent", async () => {
  await using screen = await render(
    <>
      <HaloWorkingStatusIcon className="size-3" color="#d97757" />
      <HaloLiveAccentColorContext value="#34a853">
        <HaloLiveThoughtIcon active>
          <ToolActivityIconView icon={undefined} fallbackName="brain" className="size-4" muted />
        </HaloLiveThoughtIcon>
      </HaloLiveAccentColorContext>
    </>,
  );

  const groups = [...screen.container.querySelectorAll<HTMLElement>("[data-halo-working-dots]")];
  expect(groups).toHaveLength(2);
  expect(getComputedStyle(groups[0]!.querySelector("[data-halo-dot]")!).backgroundColor).toBe(
    "rgb(217, 119, 87)",
  );
  expect(getComputedStyle(groups[1]!.querySelector("[data-halo-dot]")!).backgroundColor).toBe(
    "rgb(52, 168, 83)",
  );
});

it("does not render a duplicate Thinking row beneath a live thought with detail, and keeps both rows when a tool runs after a thought", async () => {
  {
    await using screen = await renderTimeline([userMessage, reasoning("inProgress")], true);
    await vi.waitFor(() => expect(screen.text()).toContain("Checking how the header lays out"));
    expect(screen.container.querySelectorAll("[data-halo-working-dots]")).toHaveLength(1);
    expect(screen.text()).not.toContain("Thinking");
    expect(screen.text()).not.toContain("Thought");
  }

  const activeCommand = {
    id: "command-live",
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id: "command-live",
      createdAt: CREATED_AT,
      runId: RUN_ID,
      itemType: "command_execution",
      tone: "tool",
      label: "Ran command",
      command: "bun test",
      toolLifecycleStatus: "inProgress",
    },
  } as Entry;
  await using withTool = await renderTimeline(
    [userMessage, reasoning("completed"), activeCommand],
    true,
  );
  await vi.waitFor(() => expect(withTool.text()).toContain("Running tests"));
  expect(withTool.text()).toContain("Checking how the header lays out");
  expect(withTool.text()).toContain("Running tests");
  // Mixed group (thought + active tool) renders only one live dot indicator, not two.
  expect(withTool.container.querySelectorAll("[data-halo-working-dots]")).toHaveLength(1);
  expect(withTool.ellipsis()).not.toBeNull();
  expect(withTool.brain()).toBeNull();

  await using withLiveThoughtAndTool = await renderTimeline(
    [userMessage, reasoning("inProgress"), activeCommand],
    true,
  );
  await vi.waitFor(() => expect(withLiveThoughtAndTool.text()).toContain("Running tests"));
  expect(withLiveThoughtAndTool.text()).toContain("Checking how the header lays out");
  expect(
    withLiveThoughtAndTool.container.querySelectorAll("[data-halo-working-dots]"),
  ).toHaveLength(1);
  expect(withLiveThoughtAndTool.ellipsis()).not.toBeNull();
  expect(withLiveThoughtAndTool.brain()).toBeNull();
});
