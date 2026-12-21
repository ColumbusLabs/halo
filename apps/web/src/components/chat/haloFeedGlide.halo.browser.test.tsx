import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { attachHaloFeedGlide, useHaloFeedGlideArmed } from "./haloFeedGlide.halo";
import {
  createRevealActivityStore,
  haloRevealActivity,
  type RevealActivityStore,
} from "./haloRevealActivity.halo";

function createScrollFixture() {
  const scrollNode = document.createElement("div");
  scrollNode.style.cssText =
    "position: relative; height: 200px; width: 300px; overflow-y: auto; overflow-x: hidden;";
  const content = document.createElement("div");
  content.style.cssText = "height: 1000px; width: 100%;";
  scrollNode.append(content);
  document.body.append(scrollNode);
  onTestFinished(() => scrollNode.remove());
  return { scrollNode, content };
}

function GlideArmedProbe({
  activity,
  testId,
}: {
  readonly activity: RevealActivityStore;
  readonly testId: string;
}) {
  const armed = useHaloFeedGlideArmed(true, activity);
  return <div data-testid={testId}>{armed ? "armed" : "idle"}</div>;
}

describe("haloFeedGlide sustained drag suppression", () => {
  it("keeps glide suppressed during a sustained pointer drag past the 180ms gesture timeout", () => {
    using _timers = fakeTimers();
    const { scrollNode, content } = createScrollFixture();
    const activity = createRevealActivityStore();
    const stopReveal = activity.start("thread-drag:msg-1");
    onTestFinished(stopReveal);
    const detach = attachHaloFeedGlide(scrollNode, activity);
    onTestFinished(detach);

    // Prime lastSample near the live bottom edge (scrollHeight 1000, clientHeight 200 -> end 800).
    scrollNode.scrollTop = 798;
    scrollNode.dispatchEvent(new Event("scroll"));

    // Begin a sustained drag (e.g. holding the scrollbar thumb or dragging selection).
    scrollNode.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        buttons: 1,
      }),
    );

    // Hold longer than USER_GESTURE_SUPPRESS_MS (180ms) without releasing the pointer.
    vi.advanceTimersByTime(230);

    // Content grows and scrolls while the drag is still held: glide must stay suppressed.
    content.style.height = "1040px";
    scrollNode.scrollTop = 838;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toBe("");

    // Release the pointer, wait for the post-release cooldown, and verify glide resumes.
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        buttons: 0,
      }),
    );
    vi.advanceTimersByTime(230);

    content.style.height = "1080px";
    scrollNode.scrollTop = 878;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toMatch(/^translate3d\(0(?:px)?, [0-9.]+px, 0(?:px)?\)$/);
  });

  it("clears a mouse scrollbar drag when pointermove reports buttons=0 without pointerup", () => {
    using _timers = fakeTimers();
    const { scrollNode, content } = createScrollFixture();
    const activity = createRevealActivityStore();
    const stopReveal = activity.start("thread-scrollbar:msg-1");
    onTestFinished(stopReveal);
    const detach = attachHaloFeedGlide(scrollNode, activity);
    onTestFinished(detach);

    scrollNode.scrollTop = 798;
    scrollNode.dispatchEvent(new Event("scroll"));

    scrollNode.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        button: 0,
        buttons: 1,
      }),
    );
    vi.advanceTimersByTime(230);

    content.style.height = "1040px";
    scrollNode.scrollTop = 838;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toBe("");

    // Simulate Chromium releasing a native scrollbar thumb without firing pointerup.
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        buttons: 0,
      }),
    );
    vi.advanceTimersByTime(230);

    content.style.height = "1080px";
    scrollNode.scrollTop = 878;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toMatch(/^translate3d\(0(?:px)?, [0-9.]+px, 0(?:px)?\)$/);
  });

  it("keeps glide suppressed during a sustained touch drag until touchend", () => {
    using _timers = fakeTimers();
    const { scrollNode, content } = createScrollFixture();
    const stopReveal = haloRevealActivity.start("thread-touch:msg-1");
    onTestFinished(stopReveal);
    const detach = attachHaloFeedGlide(scrollNode);
    onTestFinished(detach);

    scrollNode.scrollTop = 798;
    scrollNode.dispatchEvent(new Event("scroll"));

    scrollNode.dispatchEvent(new Event("touchstart", { bubbles: true }));
    vi.advanceTimersByTime(230);

    content.style.height = "1040px";
    scrollNode.scrollTop = 838;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toBe("");

    window.dispatchEvent(new Event("touchend", { bubbles: true }));
    vi.advanceTimersByTime(230);

    content.style.height = "1080px";
    scrollNode.scrollTop = 878;
    scrollNode.dispatchEvent(new Event("scroll"));
    expect(content.style.transform).toMatch(/^translate3d\(0(?:px)?, [0-9.]+px, 0(?:px)?\)$/);
  });
});

describe("haloFeedGlide per-feed activity scoping", () => {
  it("isolates armed state and glide transforms between separate feeds", async () => {
    const feedA = createScrollFixture();
    const feedB = createScrollFixture();
    const activityA = createRevealActivityStore();
    const activityB = createRevealActivityStore();

    const detachA = attachHaloFeedGlide(feedA.scrollNode, activityA);
    const detachB = attachHaloFeedGlide(feedB.scrollNode, activityB);
    onTestFinished(detachA);
    onTestFinished(detachB);

    await using screen = await render(
      <>
        <GlideArmedProbe activity={activityA} testId="feed-a" />
        <GlideArmedProbe activity={activityB} testId="feed-b" />
      </>,
    );

    expect(screen.getByTestId("feed-a").element().textContent).toBe("idle");
    expect(screen.getByTestId("feed-b").element().textContent).toBe("idle");

    feedA.scrollNode.scrollTop = 798;
    feedA.scrollNode.dispatchEvent(new Event("scroll"));
    feedB.scrollNode.scrollTop = 798;
    feedB.scrollNode.dispatchEvent(new Event("scroll"));

    let stopA: (() => void) | null = null;
    await act(async () => {
      stopA = activityA.start("thread-a:msg-1");
    });
    onTestFinished(() => stopA?.());

    expect(screen.getByTestId("feed-a").element().textContent).toBe("armed");
    expect(screen.getByTestId("feed-b").element().textContent).toBe("idle");

    feedA.content.style.height = "1040px";
    feedA.scrollNode.scrollTop = 838;
    feedA.scrollNode.dispatchEvent(new Event("scroll"));

    feedB.content.style.height = "1040px";
    feedB.scrollNode.scrollTop = 838;
    feedB.scrollNode.dispatchEvent(new Event("scroll"));

    expect(feedA.content.style.transform).toMatch(/^translate3d\(0(?:px)?, [0-9.]+px, 0(?:px)?\)$/);
    expect(feedB.content.style.transform).toBe("");
  });
});
