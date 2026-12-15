import { describe, expect, it } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import {
  HALO_HIDE_COMPACT_THREAD_MENU,
  HALO_TITLE_BAR_GAPS,
  haloComposerSideChats,
  haloThreadHeaderMenus,
} from "./threadHeader.halo";

const splitMenu: AppBarMenu = {
  title: "Git",
  icon: "arrow.branch",
  items: [],
};

const compactMenu: AppBarMenu = {
  title: "More actions",
  icon: "ellipsis",
  separateBackground: true,
  items: [],
};

describe("threadHeader.halo", () => {
  it("hides the compact ellipsis menu on compact chat screens", () => {
    expect(HALO_HIDE_COMPACT_THREAD_MENU).toBe(true);
    expect(
      haloThreadHeaderMenus({
        usesSplitView: false,
        splitMenus: [splitMenu],
        compactMenu,
      }),
    ).toBeUndefined();
  });

  it("preserves split view menus on wide/iPad screens", () => {
    const splitMenus = [splitMenu];
    expect(
      haloThreadHeaderMenus({
        usesSplitView: true,
        splitMenus,
        compactMenu,
      }),
    ).toBe(splitMenus);
  });

  it("uses tighter title bar gaps for symmetric compact pills", () => {
    expect(HALO_TITLE_BAR_GAPS).toBe(28);
  });

  it("keeps every side chat in the composer where the thread menu is hidden", () => {
    const chats = { sideChats: ["a", "b"], pendingSideChats: ["b"] };
    expect(haloComposerSideChats({ usesSplitView: false, open: false, ...chats })).toEqual([
      "a",
      "b",
    ]);
    expect(haloComposerSideChats({ usesSplitView: true, open: false, ...chats })).toEqual(["b"]);
    expect(haloComposerSideChats({ usesSplitView: true, open: true, ...chats })).toEqual([
      "a",
      "b",
    ]);
  });
});
