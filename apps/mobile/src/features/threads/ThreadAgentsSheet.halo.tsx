import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { formatSubagentEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, OrchestrationV2Subagent, ThreadId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useThreadAgentHistory } from "../../state/threadAgentHistory.halo";
import { mergeThreadAgentRoster } from "./threadAgentRoster.halo";

type AgentsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** All lists every agent the chat ran, fetched while shown; Active keeps the live turn's agents. */
export function useHaloThreadAgentRoster(
  target: AgentsTarget | null,
  filter: "active" | "all",
  live: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<OrchestrationV2Subagent> {
  const liveKey = live.map((subagent) => `${subagent.id}:${subagent.status}`).join();
  const history = useThreadAgentHistory(filter === "all" ? target : null, liveKey);
  return filter === "all" ? mergeThreadAgentRoster(live, history) : live;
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
      className="mb-4 mt-2 flex-row items-center gap-3 rounded-2xl bg-subtle px-3.5 py-3"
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
    <Text className="pb-1 text-xs font-t3-bold uppercase tracking-wide text-foreground-muted">
      <T context="agents sheet section">Subagents</T>
    </Text>
  );
}

export function HaloNoAgentsInChat() {
  return <T>No agents in this chat.</T>;
}
