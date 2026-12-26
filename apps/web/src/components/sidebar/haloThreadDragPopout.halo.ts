import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { M } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { readThreadShell } from "../../state/entities";
import { popOutThread } from "../../threadPopoutActions";
import { threadPopoutsSupported } from "../../threadPopoutStore";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { outlineGroupId } from "./SidebarThreadGroup";

function draggedThread(key: string | null) {
  if (
    !threadPopoutsSupported ||
    !getClientSettings().threadPopoutWindowsEnabled ||
    key === null ||
    outlineGroupId(key) !== undefined ||
    useThreadSelectionStore.getState().selectedThreadKeys.size > 1
  ) {
    return null;
  }
  const ref = parseScopedThreadKey(key);
  return ref && readThreadShell(ref) ? ref : null;
}

export function captureHaloThreadDrag(key: string, doc: Document, pointerId: number) {
  if (!draggedThread(key)) return;
  const target = doc.documentElement;
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // A native release can overtake activation. Keep the sensor's document listeners.
    return;
  }
  return () => {
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
  };
}

export function dropHaloThreadPopout(
  { x, y }: { x: number; y: number },
  key: string | null,
  messages: M,
) {
  if (x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight) return false;
  const thread = draggedThread(key);
  if (!thread) return false;
  popOutThread(thread, messages, "drag");
  return true;
}
