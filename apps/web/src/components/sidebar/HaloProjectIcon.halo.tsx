import { FolderIcon, FolderOpenIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";

export function isHaloProject(project: ProjectFaviconProject) {
  return /(?:^|[/\\])halo[/\\]?$/i.test(project.workspaceRoot);
}

export function HaloProjectIcon({
  project,
  fallbackProjects = [],
  className,
  expanded,
}: {
  project: ProjectFaviconProject;
  fallbackProjects?: readonly ProjectFaviconProject[];
  className?: string | undefined;
  expanded?: boolean;
}) {
  const candidates = [project, ...fallbackProjects];
  if (candidates.some(isHaloProject)) {
    return (
      <img
        alt=""
        src="/halo/icon-48x48.png"
        className={cn("size-4 shrink-0 rounded-[25%]", className)}
      />
    );
  }
  const custom = candidates.find((candidate) => candidate.projectIcon?.kind === "lucide");
  if (custom) return <ProjectFavicon project={custom} className={className} />;
  const Icon = expanded ? FolderOpenIcon : FolderIcon;
  return (
    <Icon
      aria-hidden
      strokeWidth={1.6}
      className={cn("size-4 shrink-0 text-sidebar-foreground/75", className)}
    />
  );
}
