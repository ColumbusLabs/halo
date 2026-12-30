import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { Sidebar, SidebarProvider, SidebarTrigger } from "./sidebar";

const OPEN_KEY = "halo-peek-test-sidebar-open";
const toggle = page.getByRole("button", { name: "Toggle main sidebar" });
// A closed sidebar sheet stays mounted but hidden.
const chat = page.getByRole("button", { name: "Another chat", includeHidden: true });
const rename = page.getByRole("textbox", { name: "Rename", includeHidden: true });
const composer = page.getByRole("textbox", { name: "Composer" });

/** Longer than a hovered sidebar waits before it closes. */
const waitOutClose = () => act(() => vi.advanceTimersByTime(1_000));

async function openShell(width: number) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => localStorage.removeItem(OPEN_KEY));
  stack.use(fakeTimers({ shouldAdvanceTime: true }));
  await page.viewport(width, 800);
  const screen = stack.use(
    await render(
      <SidebarProvider defaultOpen={false} storageKey={OPEN_KEY}>
        <Sidebar data-app-sidebar="">
          <button type="button" style={{ marginTop: 200 }}>
            Another chat
          </button>
          <input aria-label="Rename" />
        </Sidebar>
        <main className="flex flex-1 items-end justify-end">
          <textarea aria-label="Composer" className="w-40" />
        </main>
        <div className="fixed top-2 left-2 z-50" data-sidebar-control="">
          <SidebarTrigger aria-label="Toggle main sidebar" />
        </div>
      </SidebarProvider>,
    ),
  );
  await userEvent.hover(composer);
  const main = screen.container.querySelector("main")!;
  const app = stack.move();
  return {
    chatBounds: () => main.getBoundingClientRect(),
    [Symbol.asyncDispose]: () => app.disposeAsync(),
  };
}

it.each([
  { layout: "wide", width: 1000 },
  { layout: "narrow", width: 700 },
])(
  "hovering the toggle shows a closed sidebar until the mouse leaves it ($layout window)",
  async ({ width }) => {
    await using shell = await openShell(width);
    await expect.element(chat).not.toBeInViewport();
    await userEvent.click(composer);
    const before = shell.chatBounds();

    await userEvent.hover(toggle);
    await expect.element(chat).toBeInViewport();
    // It floats: the chat keeps its size, the keyboard, and the saved sidebar state.
    expect(shell.chatBounds()).toEqual(before);
    await expect.element(composer).toHaveFocus();
    expect(localStorage.getItem(OPEN_KEY)).toBeNull();

    // Picking a chat leaves the sidebar up for the next one.
    await userEvent.click(chat);
    await waitOutClose();
    await expect.element(chat).toBeInViewport();

    await userEvent.hover(composer);
    await expect.element(chat).not.toBeInViewport();
  },
);

it("clicking the toggle keeps a hovered sidebar open, and closing it does not bring it back", async () => {
  await using _shell = await openShell(1000);
  await userEvent.hover(toggle);
  await expect.element(chat).toBeInViewport();

  await userEvent.click(toggle);
  await userEvent.hover(composer);
  await waitOutClose();
  await expect.element(chat).toBeInViewport();

  await userEvent.click(toggle);
  await waitOutClose();
  await expect.element(chat).not.toBeInViewport();
});

it("stays while a name is being typed in it", async () => {
  await using _shell = await openShell(1000);
  await userEvent.hover(toggle);
  await expect.element(chat).toBeInViewport();
  await userEvent.click(rename);
  await userEvent.hover(composer);
  await waitOutClose();
  await expect.element(rename).toBeInViewport();

  await userEvent.click(composer);
  await expect.element(rename).not.toBeInViewport();
});
