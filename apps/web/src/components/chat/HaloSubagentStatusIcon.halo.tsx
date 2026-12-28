import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ReactNode } from "react";

import { useQuietThreadShellSelector } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { HaloLiveAccentColorContext, HaloWorkingStatusIcon } from "./HaloWorkingDots.halo";
import { haloModelAccentColor } from "./modelPresets.halo";

/**
 * Colors dots for the model a subagent runs. It replaces the chat's own accent even when the
 * subagent's model has none, so an agent never wears its parent's color.
 */
export function HaloSubagentAccent(props: {
  readonly model: string | null | undefined;
  readonly driver: string | undefined;
  readonly providerAccentColor: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <HaloLiveAccentColorContext
      value={haloModelAccentColor(props.model ?? "", props.driver, props.providerAccentColor)}
    >
      {props.children}
    </HaloLiveAccentColorContext>
  );
}

/** The dots at the end of a running subagent's row in its parent chat. */
export function HaloSubagentStatusIcon({
  environmentId,
  providerInstanceId,
  driver,
  remote,
  threadId,
  agent,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  /** A task in a linked environment runs a provider instance there; its driver here is only a label. */
  readonly remote: OrchestrationV2RemoteTaskChild | undefined;
  readonly threadId: ThreadId | null;
  readonly agent: Pick<OrchestrationV2Subagent, "model" | "executedModel"> | null;
  readonly label: string;
}) {
  const providersAtom = providersIgnoringCheckedAtAtom(remote?.environmentId ?? environmentId);
  const providerDriver = useAtomValue(
    providersAtom,
    (providers) => providers.find((entry) => entry.instanceId === providerInstanceId)?.driver,
  );
  const providerAccentColor = useAtomValue(
    providersAtom,
    (providers) => providers.find((entry) => entry.instanceId === providerInstanceId)?.accentColor,
  );
  const childRef =
    threadId !== null
      ? scopeThreadRef(environmentId, threadId)
      : remote
        ? scopeThreadRef(remote.environmentId, remote.threadId)
        : null;
  const childModel = useQuietThreadShellSelector(childRef, (shell) => shell?.modelSelection.model);
  return (
    <HaloSubagentAccent
      model={agent?.executedModel ?? agent?.model ?? childModel}
      driver={providerDriver ?? (remote === undefined ? driver : undefined)}
      providerAccentColor={providerAccentColor}
    >
      <HaloWorkingStatusIcon className="size-3.5" label={label} />
    </HaloSubagentAccent>
  );
}
