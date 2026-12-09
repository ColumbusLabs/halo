import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  NEW_CHAT_AUTO_FOCUS_TTL_MS,
  armNewChatAutoFocus,
  markNewChatAutoFocusConsumed,
  readPendingNewChatAutoFocus,
  resetNewChatAutoFocusForTests,
} from "./newChatAutoFocus.halo";

describe("newChatAutoFocus", () => {
  afterEach(() => {
    resetNewChatAutoFocusForTests();
  });

  it("returns null before any focus request is armed", () => {
    expect(readPendingNewChatAutoFocus(1_000)).toBeNull();
  });

  it("keeps returning the same armed id on repeated pure reads until consumed", () => {
    const id = armNewChatAutoFocus(1_000);
    expect(id).toBe(1);
    expect(readPendingNewChatAutoFocus(1_000)).toBe(id);
    expect(readPendingNewChatAutoFocus(1_500)).toBe(id);
    expect(readPendingNewChatAutoFocus(1_000 + NEW_CHAT_AUTO_FOCUS_TTL_MS)).toBe(id);

    markNewChatAutoFocusConsumed(id);
    expect(readPendingNewChatAutoFocus(1_500)).toBeNull();
  });

  it("expires after NEW_CHAT_AUTO_FOCUS_TTL_MS", () => {
    const id = armNewChatAutoFocus(1_000);
    expect(readPendingNewChatAutoFocus(1_000 + NEW_CHAT_AUTO_FOCUS_TTL_MS)).toBe(id);
    expect(readPendingNewChatAutoFocus(1_000 + NEW_CHAT_AUTO_FOCUS_TTL_MS + 1)).toBeNull();
  });

  it("re-arms with a higher id after consumption or expiry", () => {
    const first = armNewChatAutoFocus(1_000);
    markNewChatAutoFocusConsumed(first);
    expect(readPendingNewChatAutoFocus(1_100)).toBeNull();

    const second = armNewChatAutoFocus(4_000);
    expect(second).toBeGreaterThan(first);
    expect(readPendingNewChatAutoFocus(4_500)).toBe(second);

    // Consuming an older id does not clear the newer request.
    markNewChatAutoFocusConsumed(first);
    expect(readPendingNewChatAutoFocus(4_500)).toBe(second);

    markNewChatAutoFocusConsumed(second);
    expect(readPendingNewChatAutoFocus(4_500)).toBeNull();
  });
});
