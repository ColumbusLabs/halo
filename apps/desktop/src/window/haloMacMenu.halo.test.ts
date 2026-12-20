import type * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHaloMacDockMenuTemplate,
  buildHaloMacEditMenuItems,
  buildHaloMacFileMenuItems,
  buildHaloMacViewMenuItems,
  HALO_MAC_MENU_ACTIONS,
} from "./haloMacMenu.halo.ts";

describe("haloMacMenu", () => {
  it("builds native macOS File, Edit, and View items that dispatch existing menu actions", () => {
    const dispatched: string[] = [];
    const dispatch = (action: string) => dispatched.push(action);

    const fileItems = buildHaloMacFileMenuItems(dispatch);
    const editItems = buildHaloMacEditMenuItems(dispatch);
    const viewItems = buildHaloMacViewMenuItems(dispatch);

    const clickItem = (
      items: readonly Electron.MenuItemConstructorOptions[],
      label: string,
      accelerator: string,
    ) => {
      const item = items.find((entry) => entry.label === label);
      expect(item).toBeDefined();
      expect(item?.accelerator).toBe(accelerator);
      expect(item?.registerAccelerator).toBe(false);
      item?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    };

    clickItem(fileItems, "New Chat", "Cmd+N");
    clickItem(editItems, "Find in Chat", "Cmd+F");
    clickItem(viewItems, "Command Palette", "Cmd+K");
    clickItem(viewItems, "Toggle Sidebar", "Cmd+B");

    expect(dispatched).toEqual([
      HALO_MAC_MENU_ACTIONS.newChat,
      HALO_MAC_MENU_ACTIONS.findInChat,
      HALO_MAC_MENU_ACTIONS.commandPalette,
      HALO_MAC_MENU_ACTIONS.toggleSidebar,
    ]);
  });

  it("builds macOS Dock quick actions dispatching existing menu actions", () => {
    const dispatched: string[] = [];
    const dispatch = (action: string) => dispatched.push(action);

    const dockTemplate = buildHaloMacDockMenuTemplate(dispatch);
    for (const label of ["New Chat", "Command Palette", "Settings..."]) {
      const item = dockTemplate.find((entry) => entry.label === label);
      expect(item).toBeDefined();
      item?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    }
    expect(dispatched).toEqual([
      HALO_MAC_MENU_ACTIONS.newChat,
      HALO_MAC_MENU_ACTIONS.commandPalette,
      HALO_MAC_MENU_ACTIONS.openSettings,
    ]);
  });
});
