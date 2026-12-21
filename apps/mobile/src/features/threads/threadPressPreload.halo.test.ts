import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createPressPreload } from "./threadPressPreload.halo";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const start = { pageX: 100, pageY: 200 };

it("loads a press that is held still", () => {
  const press = createPressPreload();
  const preload = vi.fn();
  press.start(start, preload);
  vi.advanceTimersByTime(69);
  expect(preload).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(preload).toHaveBeenCalledTimes(1);
});

it("loads nothing once the touch scrolls or is cancelled", () => {
  const press = createPressPreload();
  const preload = vi.fn();
  press.start(start, preload);
  press.move({ pageX: 100, pageY: 193 });
  press.start(start, preload);
  press.move({ pageX: 107, pageY: 200 });
  press.start(start, preload);
  press.cancel();
  vi.runAllTimers();
  expect(preload).not.toHaveBeenCalled();
});

it("still loads after a tiny move", () => {
  const press = createPressPreload();
  const preload = vi.fn();
  press.start(start, preload);
  press.move({ pageX: 106, pageY: 194 });
  vi.runAllTimers();
  expect(preload).toHaveBeenCalledTimes(1);
});

it("replaces a pending press with the next one", () => {
  const press = createPressPreload();
  const first = vi.fn();
  const second = vi.fn();
  press.start(start, first);
  press.start(start, second);
  vi.runAllTimers();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});
