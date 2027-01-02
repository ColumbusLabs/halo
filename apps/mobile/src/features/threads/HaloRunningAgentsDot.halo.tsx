import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { LiveActivityDots } from "./live-activity-dots";
import { runningAgentsColor } from "./runningAgentsColor.halo";

/** Reads the same agents the active count does, and changes only when the color does. */
const runningAgentsColorAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) =>
    runningAgentsColor(
      deriveThreadSubagentsOverview({
        currentThreadId: ref.threadId,
        projection: get(environmentThreadDetails.subagentsSourceAtom(ref)),
        shells: get(environmentThreadShells.descendantSubagentsAtom(ref)),
        excludedChildIds: get(environmentThreadShells.excludedSubagentIdsAtom(ref)),
      }).rows,
      // A task in a linked environment runs a provider instance of that environment.
      (agent) =>
        get(
          serverEnvironment.configValueAtom(agent.remoteChild?.environmentId ?? ref.environmentId),
        )?.providers.find((provider) => provider.instanceId === agent.providerInstanceId),
    ),
  );
});

/** Dots for a chat's running agents in their model's color, or the chat's own when they differ. */
export function HaloRunningAgentsDot(props: { readonly threadRef: ScopedThreadRef }) {
  const color = useAtomValue(runningAgentsColorAtom(threadKey(props.threadRef)));
  return <LiveActivityDots size={14} {...(color === undefined ? {} : { color })} />;
}
