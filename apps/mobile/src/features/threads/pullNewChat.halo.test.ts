import { describe, expect, it } from "vite-plus/test";
import { createNewChatPull } from "./pullNewChat.halo";

function sample(y: number, height = 2000, bottom = 120) {
  return {
    contentOffset: { x: 0, y },
    contentSize: { width: 390, height },
    layoutMeasurement: { width: 390, height: 800 },
    contentInset: { top: 116, bottom, left: 0, right: 0 },
  };
}

describe("pull up for a new chat", () => {
  it("counts only travel beyond the composer and keyboard and opens once on release", () => {
    const drag = createNewChatPull();
    drag.begin(sample(1200, 2000, 420));
    expect(drag.move(sample(1620, 2000, 420))).toBe(0);
    const end = sample(1716, 2000, 420);
    expect(drag.move(end)).toBe(96);
    drag.begin(end);
    expect(drag.release(end)).toBe(true);
    expect(drag.release(end)).toBe(false);
  });

  it("allows a short conversation to trigger at a negative offset", () => {
    const drag = createNewChatPull();
    drag.begin(sample(-116, 200));
    expect(drag.move(sample(-150, 200))).toBe(0);
    expect(drag.release(sample(-20, 200))).toBe(true);
  });

  it("cancels on retreat even when only the release reports it", () => {
    const drag = createNewChatPull();
    drag.begin(sample(1320));
    expect(drag.move(sample(1430))).toBe(110);
    expect(drag.release(sample(1415))).toBe(false);
  });

  it("ignores automatic scrolling, interrupted drags and residual bounce", () => {
    const drag = createNewChatPull();
    expect(drag.move(sample(1450))).toBe(0);
    drag.begin(sample(1420));
    expect(drag.move(sample(1440))).toBe(20);
    expect(drag.move(sample(1320))).toBe(0);
    expect(drag.move(sample(1420))).toBe(100);
    drag.cancel();
    expect(drag.release(sample(1420))).toBe(false);
  });
});
