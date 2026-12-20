import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

export const HALO_MAC_MENU_ACTIONS = {
  newChat: "chat.new",
  findInChat: "chat.find",
  commandPalette: "command-palette.toggle",
  toggleSidebar: "sidebar.toggle",
  openSettings: "open-settings",
} as const;

export type HaloMacMenuDispatch = (action: string) => void;

/**
 * File menu items prepended on macOS. Accelerators use `registerAccelerator: false` so macOS
 * shows the native shortcut glyph while renderer keybindings (custom shortcuts, Settings search,
 * browser find, terminal chords) keep precedence over global menu capture.
 */
export function buildHaloMacFileMenuItems(
  dispatch: HaloMacMenuDispatch,
): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: m(msg("New Chat")),
      accelerator: "Cmd+N",
      registerAccelerator: false,
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.newChat),
    },
    { type: "separator" },
  ];
}

export function buildHaloMacEditMenuItems(
  dispatch: HaloMacMenuDispatch,
): Electron.MenuItemConstructorOptions[] {
  return [
    { type: "separator" },
    {
      label: m(msg("Find in Chat")),
      accelerator: "Cmd+F",
      registerAccelerator: false,
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.findInChat),
    },
  ];
}

export function buildHaloMacViewMenuItems(
  dispatch: HaloMacMenuDispatch,
): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: m(msg("Command Palette")),
      accelerator: "Cmd+K",
      registerAccelerator: false,
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.commandPalette),
    },
    {
      label: m(msg("Toggle Sidebar")),
      accelerator: "Cmd+B",
      registerAccelerator: false,
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.toggleSidebar),
    },
    { type: "separator" },
  ];
}

export function buildHaloMacDockMenuTemplate(
  dispatch: HaloMacMenuDispatch,
): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: m(msg("New Chat")),
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.newChat),
    },
    {
      label: m(msg("Command Palette")),
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.commandPalette),
    },
    { type: "separator" },
    {
      label: m(msg("Settings...")),
      click: () => dispatch(HALO_MAC_MENU_ACTIONS.openSettings),
    },
  ];
}

/** Installs macOS Dock quick actions when running inside Electron on darwin. */
export function installHaloMacDockMenu(
  platform: NodeJS.Platform,
  dispatch: HaloMacMenuDispatch,
): void {
  if (platform !== "darwin") return;
  try {
    const dock = Electron.app?.dock;
    if (!dock || typeof dock.setMenu !== "function") return;
    if (typeof Electron.Menu?.buildFromTemplate !== "function") return;
    dock.setMenu(Electron.Menu.buildFromTemplate(buildHaloMacDockMenuTemplate(dispatch)));
  } catch {
    // Tests that partially mock "electron" without `app`/`Menu` throw on namespace property access.
  }
}
