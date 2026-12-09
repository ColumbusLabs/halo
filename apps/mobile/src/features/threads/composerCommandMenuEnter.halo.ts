import type { ComposerTriggerKind } from "@t3tools/shared/composerTrigger";

import type { ComposerCommandItem } from "./ComposerCommandPopover";

export function highlightedComposerCommandItem(input: {
  readonly triggerKind: ComposerTriggerKind | null | undefined;
  readonly items: ReadonlyArray<ComposerCommandItem>;
  readonly disabled?: boolean;
}): ComposerCommandItem | null {
  if (input.disabled) return null;
  if (input.triggerKind !== "slash-command" && input.triggerKind !== "skill") return null;
  return input.items[0] ?? null;
}

export function composerCommandMenuSubmitProps(input: {
  readonly highlightedItem: ComposerCommandItem | null;
  readonly onSelect: (item: ComposerCommandItem) => void;
  readonly selectTitle: string;
}) {
  const { highlightedItem, onSelect, selectTitle } = input;
  if (highlightedItem === null) return {};
  return {
    enterBehavior: "send" as const,
    softReturnSubmits: true,
    onSubmit: () => onSelect(highlightedItem),
    submitTitle: selectTitle,
    alternateSubmitTitle: selectTitle,
  };
}
