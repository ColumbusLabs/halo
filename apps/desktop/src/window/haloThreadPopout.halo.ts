import * as Electron from "electron";

import { MIN_MAIN_WINDOW_SIZE } from "../settings/DesktopAppSettings.ts";

export function haloThreadDragBounds(frameName: string, size: Electron.Size) {
  if (!frameName.endsWith(":drag")) return;
  const cursor = Electron.screen.getCursorScreenPoint();
  const { workArea } = Electron.screen.getDisplayNearestPoint(cursor);
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  // Keep the title bar under the pointer where the destination display allows it.
  return {
    x: Math.max(
      workArea.x,
      Math.min(cursor.x - Math.floor(width / 2), workArea.x + workArea.width - width),
    ),
    y: Math.max(workArea.y, Math.min(cursor.y - 24, workArea.y + workArea.height - height)),
    width,
    height,
    minWidth: Math.min(MIN_MAIN_WINDOW_SIZE.width, width),
    minHeight: Math.min(MIN_MAIN_WINDOW_SIZE.height, height),
  };
}
