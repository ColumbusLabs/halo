import type { ComponentProps } from "react";

import { HaloLiveAccentColorContext } from "./HaloWorkingDots.halo";
import { ThreadWorkspaceMutationIdProvider } from "./ThreadWorkspaceReaders";

/** Upstream's workspace provider with Halo's live accent, so upstream JSX keeps its indentation. */
export function HaloThreadWorkspaceProvider({
  accentColor,
  children,
  ...props
}: ComponentProps<typeof ThreadWorkspaceMutationIdProvider> & {
  readonly accentColor: string | undefined;
}) {
  return (
    <ThreadWorkspaceMutationIdProvider {...props}>
      <HaloLiveAccentColorContext value={accentColor}>{children}</HaloLiveAccentColorContext>
    </ThreadWorkspaceMutationIdProvider>
  );
}
