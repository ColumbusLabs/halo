import {
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { M } from "gt-react";
import { openCommandPalette } from "../commandPaletteBus";
import { haloNewChatProject } from "../components/sidebar/haloNewChat.halo";
import { getClientSettings } from "../hooks/useSettings";
import { startNewThreadFromContext, type ChatThreadActionContext } from "../lib/chatThreadActions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { readProjects } from "../state/entities";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useUiStateStore } from "../uiStateStore";

export async function startHaloNewChat(context: ChatThreadActionContext, m: M) {
  const { sidebarExcludedEnvironmentIds, sidebarProjectScopeKeys } = useUiStateStore.getState();
  const settings = getClientSettings();
  const grouping = selectProjectGroupingSettings(settings);
  const groups = buildSidebarProjectSnapshots(
    {
      projects: readProjects(),
      excludedEnvironmentIds: new Set(sidebarExcludedEnvironmentIds),
      groupScratchProjects: true,
      settings: grouping,
      primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
      resolveEnvironmentLabel: () => null,
    },
    m,
  );
  const { projectGroups: scoped } = resolveSidebarProjectScope({
    groups,
    keys: sidebarProjectScopeKeys,
    settings: grouping,
  });
  const target = haloNewChatProject(
    !settings.boringSidebarEnabled && scoped.length ? scoped : pickableProjectGroups(groups),
    context.activeThread ?? context.activeDraftThread,
    context.defaultProjectRef,
  );
  if (!target) {
    openCommandPalette({ open: "new-thread-in" });
    return;
  }
  await startNewThreadFromContext({
    activeDraftThread: null,
    activeThread: undefined,
    defaultProjectRef: target,
    handleNewThread: context.handleNewThread,
  });
}
