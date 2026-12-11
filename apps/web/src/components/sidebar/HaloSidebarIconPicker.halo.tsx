import { useGT } from "gt-react";
import { lazy, Suspense } from "react";
import { useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";

const Picker = lazy(() =>
  import("../settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

export function HaloSidebarIconPicker({
  group,
  onClose,
}: {
  group: SidebarProjectSnapshot;
  onClose: () => void;
}) {
  const gt = useGT();
  const { updateProjectGroup } = useProjectGroupUpdate();
  return (
    <Suspense fallback={null}>
      <Picker
        open
        iconsOnly
        current={group.projectIcon ?? null}
        projectName={group.displayName}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onSelect={(projectIcon) =>
          void updateProjectGroup(
            group.memberProjects,
            { faviconPath: null, projectIcon },
            gt`Failed to update project icon`,
          )
        }
      />
    </Suspense>
  );
}
