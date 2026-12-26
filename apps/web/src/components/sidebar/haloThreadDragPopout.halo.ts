import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { M } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { popOutThread } from "../../threadPopoutActions";
import { threadPopoutsSupported } from "../../threadPopoutStore";
import { outlineGroupId } from "./SidebarThreadGroup";

function canPopOut(key: string | null) {
  return (
    threadPopoutsSupported &&
    getClientSettings().threadPopoutWindowsEnabled &&
    key !== null &&
    outlineGroupId(key) === undefined
  );
}

export function captureHaloThreadDrag(key: string, doc: Document, pointerId: number) {
  if (!canPopOut(key)) return;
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
  threads: ReadonlyArray<ScopedThreadRef>,
  connectedEnvironmentIds: readonly EnvironmentId[],
  messages: M,
) {
  if (x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight) return false;
  if (!canPopOut(key)) return false;
  const thread = threads[0];
  // A linked-only child needs the parent's relay reader, which a standalone chat cannot mount.
  if (threads.length !== 1 || !thread || !connectedEnvironmentIds.includes(thread.environmentId)) {
    return false;
  }
  popOutThread(thread, messages, "drag");
  return true;
}
