import { describe, expect, it } from "vite-plus/test";

import { sanitizeChatTabExpansionPreferences, toggleRememberedKey } from "./chatTabExpansion";

const keys = (count: number) => Array.from({ length: count }, (_, index) => `key-${index}`);

describe("sanitizeChatTabExpansionPreferences", () => {
  it("omits fields that are not arrays", () => {
    expect(
      sanitizeChatTabExpansionPreferences({
        chatTabCollapsedSections: "drawer-section:pinned",
        chatTabExpandedProjects: { 0: "project" },
      }),
    ).toStrictEqual({});
    expect(sanitizeChatTabExpansionPreferences({})).toStrictEqual({});
  });

  it("keeps non-empty strings once each, in order", () => {
    expect(
      sanitizeChatTabExpansionPreferences({
        chatTabCollapsedSections: ["b", "", 3, null, "a", "b"],
        chatTabExpandedProjects: [],
      }),
    ).toStrictEqual({ chatTabCollapsedSections: ["b", "a"], chatTabExpandedProjects: [] });
  });

  it("keeps the newest 200 keys", () => {
    expect(
      sanitizeChatTabExpansionPreferences({ chatTabExpandedProjects: keys(201) })
        .chatTabExpandedProjects,
    ).toStrictEqual(keys(201).slice(1));
  });
});

describe("toggleRememberedKey", () => {
  it("adds a missing key at the end and removes a present one", () => {
    expect(toggleRememberedKey(["a"], "b")).toStrictEqual(["a", "b"]);
    expect(toggleRememberedKey(["a", "b"], "a")).toStrictEqual(["b"]);
  });

  it("starts a list when nothing is remembered yet", () => {
    expect(toggleRememberedKey(undefined, "a")).toStrictEqual(["a"]);
  });

  it("drops the oldest key past 200", () => {
    expect(toggleRememberedKey(keys(200), "newest")).toStrictEqual([
      ...keys(200).slice(1),
      "newest",
    ]);
  });
});
