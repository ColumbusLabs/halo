import type { AppBarMenu } from "../../components/ui/AppBar.types";

export const HALO_HIDE_COMPACT_THREAD_MENU = true;

// Removing the compact ellipsis menu leaves symmetric leading back and trailing usage pills.
export const HALO_TITLE_BAR_GAPS = 28;

export function haloThreadHeaderMenus(params: {
  readonly usesSplitView: boolean;
  readonly splitMenus: ReadonlyArray<AppBarMenu>;
  readonly compactMenu: AppBarMenu;
}): ReadonlyArray<AppBarMenu> | undefined {
  if (params.usesSplitView) {
    return params.splitMenus;
  }
  return HALO_HIDE_COMPACT_THREAD_MENU ? undefined : [params.compactMenu];
}
