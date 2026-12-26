import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useMessages } from "gt-react";
import { useEffect } from "react";

import { dispatchCommandPalette } from "../commandPaletteStore";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { startHaloNewChat } from "../shortcuts/startHaloNewChat.halo";
import { useServerConfigs } from "../state/entities";
import { openThreadFind } from "./chat/threadFindStore";

/** Runs the Mac menu's actions. Mounted outside the palette dialog, which loads on first open. */
export function HaloMacMenuActionListener() {
  const messages = useMessages();
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const serverConfigs = useServerConfigs();
  const activeThreadKey = activeThread
    ? scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id))
    : null;
  const supportsThreadFind = activeThread
    ? serverConfigs.get(activeThread.environmentId)?.threadFind === true
    : false;
  const handleMenuAction = useStableCallback((action: string) => {
    if (action === "command-palette.toggle") {
      dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" });
      return;
    }
    if (action === "chat.new") {
      void startHaloNewChat(
        {
          activeDraftThread,
          activeThread: activeThread ?? undefined,
          defaultProjectRef,
          handleNewThread,
        },
        messages,
      );
      return;
    }
    if (action === "chat.find" && activeThreadKey !== null && supportsThreadFind) {
      openThreadFind(activeThreadKey);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop native menu actions while app shell is mounted
  useEffect(() => {
    return window.desktopBridge?.onMenuAction?.(handleMenuAction);
  }, [handleMenuAction]);

  return null;
}
