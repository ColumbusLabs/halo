import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellReadiness } from "../../state/shell";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { OpenHaloOnMacButton } from "../mac-control/OpenHaloOnMacButton.halo";
import { SettingsSection } from "./components/SettingsSection";

/** Halo's part of a machine's page: starting Halo on it, then what it is working on. */
export function HaloEnvironmentSections({
  presentation,
}: {
  readonly presentation: EnvironmentPresentation;
}) {
  const { entry, connection } = presentation;
  const { environmentId } = entry.target;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const shell = useEnvironmentShellReadiness(environmentId);
  if (!entry.enabled) return null;
  if (connection.phase === "connected" && canRead && shell.status === "live") {
    return <EnvironmentActivity environmentId={environmentId} />;
  }
  return <OpenHaloOnMacButton environmentId={environmentId} phase={connection.phase} />;
}

function EnvironmentActivity({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const activeThreads = useVisibleThreadShells().filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.archivedAt === null &&
      (threadRuntimeIsActive(thread.runtime) ||
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null),
  );
  const status = (thread: EnvironmentThreadShell) => {
    if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
      return gt`Waiting for approval`;
    }
    if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
      return gt`Waiting for input`;
    }
    switch (thread.runtime?.status) {
      case "queued":
        return gt`Queued`;
      case "waiting":
        return gt`Waiting`;
      case "preparing":
      case "starting":
        return gt`Starting`;
      default:
        return gt`Running`;
    }
  };
  return (
    <>
      <SettingsSection title={gt`Projects`}>
        {projects.length > 0 ? (
          projects.map((project) => <ListRowLayout key={project.id} label={project.title} />)
        ) : (
          <Text className="px-4 py-3 text-sm text-foreground-muted">{gt`No projects found`}</Text>
        )}
      </SettingsSection>
      <SettingsSection title={gt`Active agents`}>
        {activeThreads.length > 0 ? (
          activeThreads.map((thread) => (
            <ListRow
              key={thread.id}
              icon="text.bubble"
              label={thread.title}
              description={status(thread)}
              onPress={() =>
                selectDetail({
                  name: "Thread",
                  params: { environmentId: String(environmentId), threadId: String(thread.id) },
                })
              }
            />
          ))
        ) : (
          <Text className="px-4 py-3 text-sm text-foreground-muted">{gt`No active agents`}</Text>
        )}
      </SettingsSection>
    </>
  );
}
