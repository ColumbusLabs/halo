import { useMessages } from "gt-react";
import { FolderGit2Icon, FolderGitIcon, FolderIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";
import {
  type EnvMode,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
} from "./BranchToolbar.logic";
import { StartTruncatedPath } from "./StartTruncatedPath";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./chat/threadDetailsPanelStyles";

/** Displays the workspace folder path row below the host selector in Halo's thread details panel. */
export function HaloPanelWorkspaceFolder({
  workspaceRoot,
  forceNewWorktree: requestedForceNewWorktree,
  offersWorkspaceModes,
  envModeLocked,
  showEnvironmentIndicator,
  effectiveEnvMode: requestedEnvMode,
  activeWorktreePath,
  onShowContextMenu,
}: {
  readonly workspaceRoot?: string;
  readonly forceNewWorktree: boolean;
  readonly offersWorkspaceModes: boolean;
  readonly envModeLocked: boolean;
  readonly showEnvironmentIndicator: boolean;
  readonly effectiveEnvMode: EnvMode;
  readonly activeWorktreePath: string | null;
  readonly onShowContextMenu: (event: ReactMouseEvent, workspacePath: string) => void;
}) {
  const m = useMessages();
  const forceNewWorktree = offersWorkspaceModes && requestedForceNewWorktree;
  const effectiveEnvMode = offersWorkspaceModes ? requestedEnvMode : "local";
  const WorkspaceIcon =
    effectiveEnvMode === "worktree"
      ? FolderGit2Icon
      : activeWorktreePath && offersWorkspaceModes
        ? FolderGitIcon
        : FolderIcon;
  const workspaceLabel = forceNewWorktree
    ? resolveEnvModeLabel("worktree", m)
    : envModeLocked
      ? resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)
      : effectiveEnvMode === "worktree"
        ? resolveEnvModeLabel("worktree", m)
        : resolveCurrentWorkspaceLabel(activeWorktreePath, m);
  const workspacePath =
    forceNewWorktree || (effectiveEnvMode === "worktree" && !activeWorktreePath)
      ? null
      : (activeWorktreePath ?? workspaceRoot);

  if (!workspacePath && !(showEnvironmentIndicator && workspaceLabel)) return null;

  return (
    <div
      data-halo-workspace-folder
      onContextMenu={workspacePath ? (event) => onShowContextMenu(event, workspacePath) : undefined}
      className={cn("flex items-center", THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS)}
    >
      <WorkspaceIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      {workspacePath ? (
        <StartTruncatedPath path={workspacePath} className="min-w-0 flex-1 text-foreground/85" />
      ) : (
        <span className="min-w-0 flex-1 truncate text-foreground/85">{workspaceLabel}</span>
      )}
    </div>
  );
}
