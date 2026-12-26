import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { haloRevealActivity } from "./revealActivity.halo";
import { useJsMarkdownReveal, useNativeMarkdownReveal } from "./useMarkdownReveal.halo";

const markdown = "one two three four five six seven eight nine ten";

function Reply({ streaming }: { streaming: boolean }) {
  const input = { markdown, streaming, reduceMotion: false, animateInitialReveal: true };
  const js = useJsMarkdownReveal({ ...input, revealKey: "js" });
  const native = useNativeMarkdownReveal({ ...input, revealKey: "native" });
  const config = native.haloRevealConfig;
  return (
    <>
      <article>{js.displayedMarkdown}</article>
      {config && (
        <button
          onClick={() =>
            native.handleNativeRevealComplete({
              ...config,
              revealedOffset: markdown.length,
              completed: true,
            })
          }
        >
          Finish native reveal
        </button>
      )}
    </>
  );
}

it("settles both compiled reveal paths when the stream ends before the last word", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<Reply streaming />));
    act(() => root.render(<Reply streaming={false} />));
    expect(haloRevealActivity.isSettled("js")).toBe(false);
    expect(haloRevealActivity.isSettled("native")).toBe(false);
    expect(container.querySelector("article")?.textContent).not.toBe(markdown);
    act(() => container.querySelector("button")?.click());
    expect(haloRevealActivity.isSettled("native")).toBe(true);
    expect(container.querySelector("button")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toBe(markdown);
    expect(haloRevealActivity.isAnyActive()).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
