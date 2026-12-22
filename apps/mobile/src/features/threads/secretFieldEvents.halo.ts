import type { Dispatch, SetStateAction } from "react";

export type SecretFieldFocus = { id: string; keyboardShown: boolean } | null;
export type SetSecretFieldFocus = Dispatch<SetStateAction<SecretFieldFocus>>;

interface FieldKeyboard {
  isVisible(): boolean;
  addListener(
    event: "keyboardDidShow" | "keyboardDidHide",
    listener: () => void,
  ): { remove(): void };
}

export function trackSecretKeyboard(
  keyboard: FieldKeyboard,
  id: string,
  setFocus: SetSecretFieldFocus,
) {
  setFocus({ id, keyboardShown: keyboard.isVisible() });
  const update = (keyboardShown: boolean) => {
    setFocus((current) =>
      current?.id === id && current.keyboardShown !== keyboardShown
        ? { id, keyboardShown }
        : current,
    );
  };
  const show = keyboard.addListener("keyboardDidShow", () => update(true));
  const hide = keyboard.addListener("keyboardDidHide", () => update(false));
  return () => {
    show.remove();
    hide.remove();
    setFocus((current) => (current?.id === id ? null : current));
  };
}

export function pasteSecretText(
  editable: boolean,
  text: unknown,
  onChangeText: (value: string) => void,
) {
  if (editable && typeof text === "string" && text.length > 0) onChangeText(text);
}
