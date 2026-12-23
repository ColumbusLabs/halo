import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";

// A visible group may still contain an archived checkout on a different machine.
export function haloNewChatProject(
  groups: readonly SidebarProjectSnapshot[],
  viewed: ScopedProjectRef | null | undefined,
  last: ScopedProjectRef | null,
): ScopedProjectRef | null {
  for (const candidate of [viewed, last]) {
    if (!candidate) continue;
    for (const group of groups) {
      const match = group.memberProjects.find(
        (member) =>
          isPickableProjectMember(member) &&
          member.environmentId === candidate.environmentId &&
          member.id === candidate.projectId,
      );
      if (match) return scopeProjectRef(match.environmentId, match.id);
    }
  }
  const first = groups.find((group) => !group.archived);
  return first ? scopeProjectRef(first.environmentId, first.id) : null;
}
