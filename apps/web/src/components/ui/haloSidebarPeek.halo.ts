import { useRef } from "react";

import { useHaloHoverPeek } from "~/lib/haloHoverPeek.halo";

/** In a narrow window a hovered sidebar stays a side panel, leaving room to move off it. */
export const HALO_SIDEBAR_PEEK_SHEET_WIDTH = "min(20rem, calc(100vw - 4rem))";

/** Shows the collapsed main sidebar while the mouse is on its toggle or on the sidebar. */
export function useHaloSidebarPeek(enabled: boolean) {
  const { peeking, endPeek } = useHaloHoverPeek({
    id: "sidebar",
    document,
    triggerSelector: '[data-sidebar-control] [data-sidebar="trigger"]',
    panelSelector: "[data-app-sidebar]",
    enabled,
  });
  // A sheet shown by hovering leaves the keyboard where it was, when it opens and when it closes.
  const openedByPeek = useRef(false);
  return {
    peeking,
    onSheetOpenChange: (reason: string) => {
      if (peeking && reason !== "focus-out") endPeek();
    },
    sheetProps: {
      "data-halo-sidebar-peek": peeking ? "" : undefined,
      initialFocus: () => {
        openedByPeek.current = peeking;
        return !peeking;
      },
      finalFocus: () => !openedByPeek.current,
    },
  };
}
