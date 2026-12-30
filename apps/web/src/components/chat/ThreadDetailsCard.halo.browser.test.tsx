import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { PanelLayoutControls } from "./PanelLayoutControls";
import { ThreadDetailsCard } from "./ThreadDetailsCard";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 900, height: 700 };
const placement = { x: 608, y: 0, right: 12, width: 280, height: 400 } as const;

function Chat({ presentation }: { presentation: "inline" | "popover" }) {
  const anchor = useRef<HTMLElement | null>(null);
  const [handle] = useState(PopoverCreateHandle);
  const open = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, presentation),
  );
  return (
    <div className="fixed inset-0">
      <header ref={anchor} className="flex h-13 items-center justify-end pr-3">
        <PanelLayoutControls
          terminalAvailable
          terminalOpen={false}
          terminalShortcutLabel={null}
          threadPanelOpen={open}
          threadPanelPresentation={presentation}
          threadPanelPopoverHandle={handle}
          threadPanelShortcutLabel={null}
          rightPanelAvailable
          rightPanelOpen={false}
          rightPanelShortcutLabel={null}
          onToggleTerminal={() => {}}
          onToggleThreadPanel={() =>
            useRightPanelStore.getState().toggleThreadPanel(threadRef, presentation)
          }
          onToggleRightPanel={() => {}}
        />
      </header>
      <div className="relative h-150">
        <textarea aria-label="Composer" className="absolute bottom-0 left-0" />
        <ChatCanvasContext
          value={{
            container,
            lane: { padding: 48, minChatWidth: 640 },
            layout: resolveChatCanvasLayout({ container, preview: null }),
            previewKey: null,
            measureDetailsCard: () => {},
            detailsCardTopInset: 0,
            preferredDetailsCard: placement,
            detailsCardPlacement: presentation === "inline" ? placement : null,
          }}
        >
          <ThreadDetailsCard
            threadRef={threadRef}
            anchor={anchor}
            handle={handle}
            contentKey="usage"
          >
            {() => (
              <p style={{ height: 200 }}>
                <span>Usage limits</span> <button type="button">Refresh</button>
              </p>
            )}
          </ThreadDetailsCard>
        </ChatCanvasContext>
      </div>
    </div>
  );
}

const toggle = page.getByRole("button", { name: "Toggle thread details panel" });
const usage = page.getByText("Usage limits");
const composer = page.getByRole("textbox", { name: "Composer" });
/** Longer than hovered details wait before they close. */
const waitOutClose = () => act(() => vi.advanceTimersByTime(1_000));

it.each(["popover", "inline"] as const)(
  "hovering the toggle shows thread details until the mouse leaves them (%s)",
  async (presentation) => {
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    // The inline card starts open.
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, presentation, false);
    await page.viewport(900, 700);
    await using _screen = await render(<Chat presentation={presentation} />);
    await userEvent.click(composer);

    await userEvent.hover(toggle);
    await expect.element(usage).toBeVisible();
    await expect.element(composer).toHaveFocus();
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await waitOutClose();
    await expect.element(usage).toBeVisible();
    await userEvent.click(composer);
    await expect.element(usage).not.toBeInTheDocument();
    await expect.element(composer).toHaveFocus();

    // A click keeps it, and the next one closes it for good.
    await userEvent.hover(toggle);
    await expect.element(usage).toBeVisible();
    await userEvent.click(toggle);
    await userEvent.hover(composer);
    await waitOutClose();
    await expect.element(usage).toBeVisible();
    await userEvent.click(toggle);
    await expect.element(usage).not.toBeInTheDocument();
    await waitOutClose();
    await expect.element(usage).not.toBeInTheDocument();
  },
);
