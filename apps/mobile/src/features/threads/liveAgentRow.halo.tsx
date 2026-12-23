import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import type { OpenThread } from "../home/HostPressurePill";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  chatsNeedingAgentDetail,
  liveAgentRowsByParent,
  NO_LIVE_AGENTS,
  sameLiveAgentRows,
  type DetailSubagents,
  type LiveAgentListItem,
} from "./liveAgentRows.halo";
import { modelAccentColor } from "./model-preset-switcher";
import { threadRowStatusLabel } from "./thread-list-items";
import { ThreadRowStatusIcon } from "./thread-list-v2-items.halo";

const NO_LIVE_AGENTS_ATOM = Atom.make(NO_LIVE_AGENTS);

// Quiet shells skip streaming churn; the map only changes when an agent starts, finishes, or
// changes title or status, so the list re-renders only then. Only a chat running agents its
// shell cannot name opens its detail, the same read its Agents sheet makes, until they finish.
const liveAgentRowsAtom = (() => {
  let previous = NO_LIVE_AGENTS;
  // A chat's detail unloads while the covered list is unsubscribed. Its last agents hold until it
  // reloads, so their rows don't vanish and come back.
  let lastDetail: DetailSubagents = new Map();
  return Atom.make((get) => {
    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    const detail = new Map(
      chatsNeedingAgentDetail(threads).map((ref) => {
        const key = scopedThreadKey(ref.environmentId, ref.threadId);
        const subagents = get(environmentThreadDetails.subagentsSourceAtom(ref))?.subagents;
        return [key, subagents ?? lastDetail.get(key) ?? []] as const;
      }),
    );
    lastDetail = detail;
    const next = liveAgentRowsByParent(threads, detail);
    if (sameLiveAgentRows(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("halo-live-agent-rows"));
})();

export function useLiveAgentRows(enabled: boolean, visible: boolean) {
  return useAtomValueWhileVisible(enabled ? liveAgentRowsAtom : NO_LIVE_AGENTS_ATOM, visible);
}

// Parent titles start 40pt in inside a folder and 12pt in outside one.
const PARENT_TITLE_INSET = { indented: 40, flush: 12 } as const;
const CONNECTOR_WIDTH = 14;

const BUSY_STATUSES = new Set(["preparing", "working", "waiting", "connecting", "reconnecting"]);

/** A running agent under its chat in the iPhone chat list; it opens the agent's own chat. */
export function LiveAgentRow(props: {
  readonly item: LiveAgentListItem;
  readonly onOpenThread: OpenThread;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, last, indented, parentTitle } = props.item;
  const busy = BUSY_STATUSES.has(row.status);
  const statusEntry = threadRowStatusLabel(row.status, { goalActive: false, unread: false });
  const statusText = statusEntry?.label == null ? null : m(statusEntry.label);
  return (
    <Pressable
      testID={props.item.key}
      accessibilityRole="button"
      accessibilityLabel={[
        gt`Agent ${{ title: row.title }}, in ${{ chat: parentTitle }}`,
        statusText,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={gt`Opens this agent's chat.`}
      onPress={() =>
        props.onOpenThread({
          environmentId: String(row.environmentId),
          threadId: String(row.threadId),
        })
      }
      className="min-h-9 flex-row items-center gap-1.5 pr-3 active:opacity-60"
      style={{ paddingLeft: PARENT_TITLE_INSET[indented ? "indented" : "flush"] + 4 }}
    >
      <View className="self-stretch" style={{ width: CONNECTOR_WIDTH }}>
        <View
          className="absolute left-0 top-0 border-dot-separator"
          style={{
            height: "50%",
            width: CONNECTOR_WIDTH - 4,
            borderLeftWidth: 1,
            borderBottomWidth: 1,
            borderBottomLeftRadius: 6,
          }}
        />
        {last ? null : (
          <View
            className="absolute bottom-0 left-0 border-dot-separator"
            style={{ top: "50%", borderLeftWidth: 1 }}
          />
        )}
      </View>
      <Text className="min-w-0 flex-1 text-[15px] text-drawer-foreground-muted" numberOfLines={1}>
        {row.title}
      </Text>
      {statusEntry ? (
        <View className="flex-row items-center gap-1">
          <ThreadRowStatusIcon
            name={statusEntry.icon}
            size={13}
            tintColorClassName={statusEntry.iconTintClassName}
            working={busy}
            workingColor={busy ? modelAccentColor(row.model, undefined, undefined) : undefined}
          />
          {busy || statusText === null ? null : (
            <Text className={cn("text-sm font-t3-medium", statusEntry.className)}>
              {statusText}
            </Text>
          )}
        </View>
      ) : null}
    </Pressable>
  );
}
