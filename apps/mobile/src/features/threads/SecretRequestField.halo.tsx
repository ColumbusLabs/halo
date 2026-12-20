import { ClipboardPasteButton, getStringAsync, isPasteButtonAvailable } from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useId, useRef, type Dispatch, type SetStateAction } from "react";
import { Keyboard, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import type { SecretTextInputProps } from "../../components/ui/SecretTextInput.types";

export type SecretFieldFocus = { id: string; keyboardShown: boolean } | null;
export type SetSecretFieldFocus = Dispatch<SetStateAction<SecretFieldFocus>>;

export function SecretRequestField({
  setFocus,
  ...props
}: SecretTextInputProps & {
  readonly setFocus: SetSecretFieldFocus;
}) {
  const gt = useGT();
  const id = useId();
  const subscription = useRef<ReturnType<typeof Keyboard.addListener> | null>(null);
  const blur = useCallback(() => {
    subscription.current?.remove();
    subscription.current = null;
    setFocus((current) => (current?.id === id ? null : current));
  }, [id, setFocus]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A recycled or resolved card can disappear without a native blur.
  useEffect(() => blur, [blur]);

  const focus = () => {
    // Let the keyboard lift the field once, then ignore Passwords bar height changes.
    setFocus({ id, keyboardShown: Keyboard.isVisible() });
    subscription.current?.remove();
    subscription.current = Keyboard.addListener("keyboardDidShow", () => {
      setFocus((current) =>
        current?.id === id && !current.keyboardShown ? { id, keyboardShown: true } : current,
      );
    });
  };
  const paste = (text: string) => {
    if (props.editable && text.length > 0) props.onChangeText(text);
  };
  const label = gt({ context: "verb" })`Paste`;
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1">
        <SecretTextInput {...props} onFocus={focus} onBlur={blur} />
      </View>
      {isPasteButtonAvailable ? (
        <ClipboardPasteButton
          accessibilityLabel={label}
          accessibilityHint={props.accessibilityLabel}
          acceptedContentTypes={["plain-text"]}
          displayMode="labelOnly"
          style={{ width: 84, height: 44, opacity: props.editable ? 1 : 0.5 }}
          pointerEvents={props.editable ? "auto" : "none"}
          onPress={(data) => {
            if (data.type === "text") paste(data.text);
          }}
        />
      ) : (
        <Button
          label={label}
          accessibilityHint={props.accessibilityLabel}
          tone="secondary"
          disabled={!props.editable}
          onPress={() => void getStringAsync().then(paste, () => {})}
        />
      )}
    </View>
  );
}
