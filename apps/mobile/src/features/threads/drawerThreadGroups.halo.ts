import {
  threadGroupCollapsed,
  threadGroups,
  toggleThreadGroupCollapse,
} from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { buildThreadListV2Items, type ThreadListV2Item } from "./threadListV2";

const SECTIONS: readonly ThreadListSection[] = [
  "pinned",
  "active",
  "working",
  "snoozed",
  "settled",
];

/** Toggles that open every group of `threads` in every section. */
export function expandedThreadGroupKeys(
  threads: readonly EnvironmentThreadShell[],
): ReadonlySet<string> {
  const toggled = new Set<string>();
  for (const id of threadGroups(threads).keys()) {
    for (const section of SECTIONS) {
      if (!threadGroupCollapsed(section, id, toggled)) continue;
      for (const key of toggleThreadGroupCollapse([], section, id)) toggled.add(key);
    }
  }
  return toggled;
}

function ungrouped(item: ThreadListV2Item): ThreadListV2Item {
  if (item.outline === undefined && !item.groupEnd && !item.groupActive) return item;
  return { ...item, outline: undefined, groupEnd: false, groupActive: false };
}

/**
 * Browsing the iPhone chat list files every chat under its project or date, where a group's
 * heading has no place, so there no group hides its chats and each chat is its own row.
 */
export function buildDrawerThreadListV2Items(
  input: Parameters<typeof buildThreadListV2Items>[0] & { readonly flatThreadGroups?: boolean },
) {
  const { flatThreadGroups, ...layoutInput } = input;
  if (!flatThreadGroups) return buildThreadListV2Items(layoutInput);
  const layout = buildThreadListV2Items({
    ...layoutInput,
    toggledGroupKeys: expandedThreadGroupKeys(layoutInput.threads),
  });
  return { ...layout, items: layout.items.map(ungrouped), groupHeadings: [] };
}
