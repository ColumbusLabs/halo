import type { NavigationTab } from "./navigation-tab-order";

/** Pull requests open from Settings and keep their own native slot. */
export const HALO_PHONE_TAB_ORDER = [
  "issues",
  "threads",
  "pullRequests",
  "usage",
] as const satisfies readonly NavigationTab[];

export type HaloDockTab = "issues" | "threads" | "settings" | "usage";

/** The order the iPhone bar draws its tabs in. */
export const HALO_PHONE_DOCK_TABS: readonly HaloDockTab[] = [
  "issues",
  "threads",
  "settings",
  "usage",
];

export const HALO_TAB_ROW_HEIGHT = 48;

/** The iPhone tab bar's full height; its row dips partly into the home indicator's inset. */
export function haloTabBarHeight(bottomInset: number) {
  return HALO_TAB_ROW_HEIGHT + Math.max(bottomInset - 12, 8);
}

export function haloDockSelection(selected: NavigationTab, settingsOpen: boolean): HaloDockTab {
  if (settingsOpen || selected === "pullRequests") return "settings";
  return selected === "workflows" ? "threads" : selected;
}

/**
 * Whether tapping Chats without columns may reopen the last chat instead of landing on the
 * tab's root page. On Halo's iPhone bar every tab button always opens its first page.
 */
export function haloPhoneTabReopensChat(phoneTabs: boolean) {
  return !phoneTabs;
}

/** Home's params for an iPhone Usage link; the Usage tab reads `tab` for the view it opens on. */
export interface HaloUsageLinkParams {
  readonly haloTab: "usage";
  readonly tab?: string;
  readonly tabRequestId: number;
}

export function isHaloUsageLinkParams(params: unknown): params is HaloUsageLinkParams {
  return (
    typeof params === "object" &&
    params !== null &&
    "haloTab" in params &&
    params.haloTab === "usage"
  );
}
