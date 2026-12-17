import { getMessages, mSource, onLocaleChange, type M } from "gt-react-native";

let current: M = mSource;
let latest: string | undefined;

onLocaleChange((locale) => {
  latest = locale;
  return getMessages().then((messages) => {
    if (latest === locale) current = messages;
  });
});

/**
 * Resolves a `msg()` in the language on screen, at call time, for Halo code outside React.
 * Upstream dropped its global resolver; English until GT reports a locale.
 */
export const m = ((message, values) => current(message, values)) as M;
