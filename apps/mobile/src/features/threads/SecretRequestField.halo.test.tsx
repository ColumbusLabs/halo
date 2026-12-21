import { expect, it } from "vite-plus/test";
import { pasteSecretText } from "./secretFieldEvents.halo";

it("preserves pasted text and URL strings without clearing the field on an empty clipboard result", () => {
  const changes: string[] = [];
  const change = (value: string) => changes.push(value);
  for (const text of [" token ", "https://example.test/", null, undefined, "", { type: "image" }]) {
    pasteSecretText(true, text, change);
  }
  pasteSecretText(false, "disabled", change);
  expect(changes).toEqual([" token ", "https://example.test/"]);
});
