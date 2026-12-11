import { haloProductName } from "@t3tools/shared/haloProductName";
import { m as translate } from "gt-i18n";

// Only the running app is branded; the tests see upstream's copy.
export const haloAppText = (text: string): string =>
  process.versions.electron === undefined ? text : haloProductName(text);

export const haloM: typeof translate = ((...args: Parameters<typeof translate>) => {
  const text = translate(...args);
  return typeof text === "string" ? haloAppText(text) : text;
}) as typeof translate;
