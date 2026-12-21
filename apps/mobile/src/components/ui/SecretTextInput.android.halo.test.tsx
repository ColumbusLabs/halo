import { describe, expect, it } from "vite-plus/test";
import type {
  SecretFieldFocus,
  SetSecretFieldFocus,
} from "../../features/threads/SecretRequestField.halo";
import { trackSecretKeyboard } from "../../features/threads/secretFieldEvents.halo";

function keyboardFixture() {
  let focus: SecretFieldFocus = null;
  const setFocus: SetSecretFieldFocus = (next) => {
    focus = typeof next === "function" ? next(focus) : next;
  };
  const listeners = {
    keyboardDidShow: new Set<() => void>(),
    keyboardDidHide: new Set<() => void>(),
  };
  const keyboard = {
    isVisible: () => true,
    addListener(event: keyof typeof listeners, listener: () => void) {
      listeners[event].add(listener);
      return { remove: () => listeners[event].delete(listener) };
    },
  };
  return {
    start: (id: string) => trackSecretKeyboard(keyboard, id, setFocus),
    current: () => focus,
    emit(event: keyof typeof listeners) {
      for (const listener of listeners[event]) listener();
    },
    listeners,
  };
}

describe("secret input keyboard ownership", () => {
  it("rearms keyboard lift after Android Back hides the keyboard without blurring", () => {
    const field = keyboardFixture();
    const release = field.start("first");
    expect(field.current()).toEqual({ id: "first", keyboardShown: true });
    field.emit("keyboardDidHide");
    expect(field.current()).toEqual({ id: "first", keyboardShown: false });
    field.emit("keyboardDidShow");
    expect(field.current()).toEqual({ id: "first", keyboardShown: true });
    release();
    expect(field.current()).toBeNull();
    expect(field.listeners.keyboardDidShow.size).toBe(0);
    expect(field.listeners.keyboardDidHide.size).toBe(0);
  });

  it("ignores a previous field's late blur and keyboard events", () => {
    const field = keyboardFixture();
    const release = field.start("first");
    const stale = [...field.listeners.keyboardDidHide];
    const finish = field.start("second");
    release();
    for (const listener of stale) listener();
    expect(field.current()).toEqual({ id: "second", keyboardShown: true });
    field.emit("keyboardDidHide");
    expect(field.current()).toEqual({ id: "second", keyboardShown: false });
    finish();
  });
});
