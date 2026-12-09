import { describe, expect, it, vi } from "vite-plus/test";

import type { ComposerCommandItem } from "./ComposerCommandPopover";
import {
  composerCommandMenuSubmitProps,
  highlightedComposerCommandItem,
} from "./composerCommandMenuEnter.halo";

const SKILL_ITEM: ComposerCommandItem = {
  id: "skill:review",
  type: "skill",
  skill: {
    name: "review",
    displayName: "Review",
    shortDescription: "Review changes",
    description: "Review changes",
    enabled: true,
    userInvocable: true,
    scope: "repo",
    path: "/repo/.agents/skills/review/SKILL.md",
  },
  label: "Review",
  description: "Review changes",
};

const SLASH_COMMAND_ITEM: ComposerCommandItem = {
  id: "cmd:model",
  type: "slash-command",
  command: "model",
  label: "/model",
  description: "Switch model",
};

const PATH_ITEM: ComposerCommandItem = {
  id: "path:src/app.ts",
  type: "path",
  path: "src/app.ts",
  kind: "file",
  label: "app.ts",
  description: "src",
};

const PR_ITEM: ComposerCommandItem = {
  id: "pr:42",
  type: "pull-request",
  pullRequest: {
    number: 42,
    title: "Fix bug",
    url: "https://example.com/pr/42",
    state: "open",
    isDraft: false,
    headBranch: "fix-bug",
    baseBranch: "main",
  },
  label: "#42",
  description: "Fix bug",
};

describe("highlightedComposerCommandItem", () => {
  it("highlights the first item for slash-command triggers (skills and commands)", () => {
    expect(
      highlightedComposerCommandItem({
        triggerKind: "slash-command",
        items: [SKILL_ITEM, SLASH_COMMAND_ITEM],
      }),
    ).toBe(SKILL_ITEM);
    expect(
      highlightedComposerCommandItem({
        triggerKind: "slash-command",
        items: [SLASH_COMMAND_ITEM, SKILL_ITEM],
      }),
    ).toBe(SLASH_COMMAND_ITEM);
  });

  it("highlights the first item for skill triggers", () => {
    expect(
      highlightedComposerCommandItem({
        triggerKind: "skill",
        items: [SKILL_ITEM],
      }),
    ).toBe(SKILL_ITEM);
  });

  it("returns null for path, pull-request, empty items, or disabled state", () => {
    expect(
      highlightedComposerCommandItem({
        triggerKind: "path",
        items: [PATH_ITEM],
      }),
    ).toBeNull();
    expect(
      highlightedComposerCommandItem({
        triggerKind: "pull-request",
        items: [PR_ITEM],
      }),
    ).toBeNull();
    expect(
      highlightedComposerCommandItem({
        triggerKind: "slash-command",
        items: [],
      }),
    ).toBeNull();
    expect(
      highlightedComposerCommandItem({
        triggerKind: "slash-command",
        items: [SKILL_ITEM],
        disabled: true,
      }),
    ).toBeNull();
  });
});

describe("composerCommandMenuSubmitProps", () => {
  it("returns an empty object when no item is highlighted", () => {
    expect(
      composerCommandMenuSubmitProps({
        highlightedItem: null,
        onSelect: vi.fn(),
        selectTitle: "Select",
      }),
    ).toEqual({});
  });

  it("wires enterBehavior, softReturnSubmits, titles, and onSubmit to select the highlighted item", () => {
    const onSelect = vi.fn();
    const submitProps = composerCommandMenuSubmitProps({
      highlightedItem: SKILL_ITEM,
      onSelect,
      selectTitle: "Select",
    });

    expect(submitProps).toMatchObject({
      enterBehavior: "send",
      softReturnSubmits: true,
      submitTitle: "Select",
      alternateSubmitTitle: "Select",
    });
    submitProps.onSubmit?.();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(SKILL_ITEM);
  });
});
