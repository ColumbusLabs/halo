import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { FolderIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";

export function haloStatusLabelClassName(controlsTakeRoom: boolean) {
  return cn(
    "group-has-[:focus-visible]/sidebar-status-slot:opacity-0",
    controlsTakeRoom &&
      "group-has-[:focus-visible]/sidebar-status-slot:pointer-events-none group-has-[:focus-visible]/sidebar-status-slot:absolute group-has-[:focus-visible]/sidebar-status-slot:right-0",
  );
}

export function haloPriorityLayout(props: {
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
  environmentLabel: string | null;
}) {
  const projectName = props.project?.isScratch
    ? null
    : props.projectDisplayName || props.project?.title || null;
  const hasContext = Boolean(props.environmentLabel || projectName);
  return {
    projectName,
    environmentLabel: props.environmentLabel,
    accessibleContext: [props.environmentLabel, projectName].filter(Boolean).join(", "),
    surface: cn("flex items-center gap-1.5 px-2.5", hasContext ? "h-12 pt-6" : "h-8"),
    offscreen: hasContext
      ? "[contain-intrinsic-size:auto_--spacing(12)]"
      : "[contain-intrinsic-size:auto_--spacing(8)]",
  };
}

// A narrow sidebar still needs to distinguish repositories under the same owner.
function ProjectName({ name }: { name: string }) {
  const slash = name.lastIndexOf("/");
  if (slash <= 0 || slash === name.length - 1) {
    return (
      <span className="truncate" dir="auto">
        {name}
      </span>
    );
  }
  return (
    <span className="flex min-w-0" dir="ltr">
      <span className="truncate">{name.slice(0, slash)}</span>
      <span className="max-w-full shrink-0 truncate">{name.slice(slash)}</span>
    </span>
  );
}

export function HaloPriorityTitle(props: {
  layout: ReturnType<typeof haloPriorityLayout>;
  machine: EnvironmentMachineKind;
  children: ReactNode;
}) {
  const { environmentLabel, projectName } = props.layout;
  if (!environmentLabel && !projectName) return props.children;

  return (
    <>
      <span className="absolute inset-x-2.5 top-1 flex h-5 min-w-0 items-center gap-1.5 leading-5">
        {props.children}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-xs text-sidebar-muted-foreground">
        {environmentLabel ? (
          <span className={cn("flex min-w-0 items-center gap-1", projectName && "max-w-[45%]")}>
            <EnvironmentMachineIcon aria-hidden kind={props.machine} className="size-3 shrink-0" />
            <span className="truncate" dir="auto">
              {environmentLabel}
            </span>
          </span>
        ) : null}
        {projectName ? (
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <FolderIcon aria-hidden strokeWidth={1.5} className="size-3 shrink-0" />
            <ProjectName name={projectName} />
          </span>
        ) : null}
      </span>
    </>
  );
}
