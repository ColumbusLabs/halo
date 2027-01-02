import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { formatSubagentEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useThreadAgentHistory } from "../../state/threadAgentHistory.halo";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { mergeThreadAgentSource } from "./threadAgentRoster.halo";
import {
  deriveThreadTurnSubagents,
  resolveThreadSubagentsPillSegment,
  type SubagentPillSegment,
} from "./threadAgentsPill.halo";

type AgentsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type ThreadAgentSource = Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;

/** All widens the overview with every agent the chat ran, fetched while shown. */
export function useHaloThreadAgentSource(
  target: AgentsTarget | null,
  filter: "active" | "all",
  live: ThreadAgentSource | null,
): ThreadAgentSource | null {
  const liveKey = (live?.subagents ?? [])
    .map((subagent) => `${subagent.id}:${subagent.status}`)
    .join();
  const history = useThreadAgentHistory(filter === "all" ? target : null, liveKey);
  return filter === "all" ? mergeThreadAgentSource(live, history) : live;
}

const NO_SUBAGENTS_ATOM = Atom.make<ThreadAgentSource | null>(null);
const NO_DESCENDANTS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);
const NO_EXCLUDED_CHILDREN_ATOM = Atom.make(null);

/** The composer pill, without the archived children the agents sheet leaves out. */
export function useThreadAgentsPill(
  target: AgentsTarget | null,
  hasSubagents: boolean,
  activeAgentCount: number,
): SubagentPillSegment | null {
  const messages = useMessages();
  const source = useAtomValue(
    target === null ? NO_SUBAGENTS_ATOM : environmentThreadDetails.subagentsSourceAtom(target),
  );
  const shells = useAtomValue(
    target === null ? NO_DESCENDANTS_ATOM : environmentThreadShells.descendantSubagentsAtom(target),
  );
  const excludedChildIds = useAtomValue(
    target === null
      ? NO_EXCLUDED_CHILDREN_ATOM
      : environmentThreadShells.excludedSubagentIdsAtom(target),
  );
  if (!hasSubagents) return null;
  const turn =
    source === null ? null : deriveThreadTurnSubagents(source, { shells, excludedChildIds });
  return resolveThreadSubagentsPillSegment(activeAgentCount, turn, messages);
}

export function HaloAgentsOrchestrator(props: AgentsTarget) {
  const gt = useGT();
  const messages = useMessages();
  const shell = useThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const config = useEnvironmentServerConfig(props.environmentId);
  const selection = shell?.modelSelection;
  if (shell === null || selection === undefined) return null;
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const { modelLabel, modelSlug } = resolveSubagentMetadata(
    { model: null, modelSelection: selection, provider },
    messages,
  );
  const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });
  const label = effort ? `${modelLabel} · ${effort}` : modelLabel;
  return (
    <View
      accessible
      accessibilityLabel={gt`Orchestrated by ${{ label }}`}
      className="flex-row items-center gap-3 rounded-2xl bg-subtle px-3.5 py-3"
    >
      <ProviderIcon provider={provider?.driver} iconUrl={provider?.iconUrl} size={28} />
      <View className="min-w-0 flex-1">
        <Text className="text-xs text-foreground-muted">
          <T>Orchestrated by</T>
        </Text>
        <Text className="font-t3-semibold text-base text-foreground" numberOfLines={1}>
          {label}
        </Text>
      </View>
    </View>
  );
}

export function HaloAgentsSectionLabel() {
  return (
    <Text className="-mb-2 px-2 text-xs font-t3-bold uppercase tracking-wide text-foreground-muted">
      <T context="agents sheet section">Subagents</T>
    </Text>
  );
}

export function HaloNoAgentsInChat() {
  return <T>No agents in this chat.</T>;
}

export type HaloAgentsFilterValue = "active" | "all";

/** Agents opens on Active while the current turn has agents running, otherwise on All. */
export function useHaloAgentsFilter(target: AgentsTarget) {
  const source = useAtomValue(environmentThreadDetails.subagentsSourceAtom(target));
  return useState<HaloAgentsFilterValue>(() =>
    source !== null && (deriveThreadTurnSubagents(source)?.liveCount ?? 0) > 0 ? "active" : "all",
  );
}

/** Active keeps rows that are working or hold a working nested agent. */
export function filterHaloAgentRows<Row extends { readonly subtreeActive: boolean }>(
  rows: ReadonlyArray<Row>,
  filter: HaloAgentsFilterValue,
): ReadonlyArray<Row> {
  return filter === "all" ? rows : rows.filter((row) => row.subtreeActive);
}

export function HaloAgentsFilter(props: {
  readonly selected: HaloAgentsFilterValue;
  readonly onSelect: (value: HaloAgentsFilterValue) => void;
}) {
  const gt = useGT();
  return (
    <SegmentedControl
      size="compact"
      className="w-36"
      options={[
        { value: "active", label: gt({ context: "agents filter" })`Active` },
        { value: "all", label: gt({ context: "agents filter" })`All` },
      ]}
      selected={props.selected}
      onSelect={props.onSelect}
    />
  );
}
