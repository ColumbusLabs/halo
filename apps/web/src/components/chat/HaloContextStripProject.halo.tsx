import { FolderIcon } from "lucide-react";

import { ComposerContextLabel } from "../ComposerContextLabel";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function HaloContextStripProject({
  title,
  workspaceRoot,
}: {
  title: string;
  workspaceRoot: string;
}) {
  return (
    <SharedTooltipTrigger
      label={workspaceRoot}
      variant="path"
      render={
        <span
          data-composer-context-control
          className="inline-flex h-7 min-w-0 max-w-[40%] flex-initial items-center gap-1 px-1.75 text-foreground/70 text-sm sm:h-6 sm:text-xs dark:text-muted-foreground"
        />
      }
    >
      <FolderIcon aria-hidden className="size-4 shrink-0 sm:size-3.5" />
      <ComposerContextLabel>{title}</ComposerContextLabel>
    </SharedTooltipTrigger>
  );
}
