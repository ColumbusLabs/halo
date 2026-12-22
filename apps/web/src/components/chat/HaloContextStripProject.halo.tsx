import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { T, useGT } from "gt-react";
import { FolderIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

export function HaloWorkspaceMenu({
  path,
  children,
  className,
  explanation,
}: {
  path: string | null;
  children: ReactNode;
  className: string;
  explanation?: string;
}) {
  const gt = useGT();
  const floating = useComposerMenuProps();
  const { copyToClipboard } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Failed to copy path` }),
  });
  return (
    <Menu>
      <MenuTrigger
        render={<ComposerControl size="xs" />}
        data-composer-context-control
        className={className}
      >
        {children}
      </MenuTrigger>
      <MenuPopup side="top" align="start" className="max-w-80" {...floating}>
        <MenuGroup>
          <MenuGroupLabel className="whitespace-normal break-all">
            {path ? <bdi dir="ltr">{path}</bdi> : explanation}
          </MenuGroupLabel>
          {path ? (
            <MenuItem onClick={() => copyToClipboard(formatFilePathForClipboard(path))}>
              <T>Copy full path</T>
            </MenuItem>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

export function HaloContextStripProject({
  title,
  workspaceRoot,
}: {
  title: string;
  workspaceRoot: string;
}) {
  const content = (
    <>
      <FolderIcon aria-hidden className="size-4 shrink-0 sm:size-3.5" />
      <ComposerContextLabel>{title}</ComposerContextLabel>
    </>
  );
  const className = "min-w-0 max-w-[40%] flex-initial";
  return (
    <HaloWorkspaceMenu path={workspaceRoot} className={className}>
      {content}
    </HaloWorkspaceMenu>
  );
}
