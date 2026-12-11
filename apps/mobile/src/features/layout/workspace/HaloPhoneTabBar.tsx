import { useAtomValue } from "@effect/atom-react";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { pendingHaloProviderUpdateCountAtom } from "../../settings/haloProviderUpdatesAtom.halo";
import {
  HALO_PHONE_DOCK_TABS,
  HALO_TAB_ROW_HEIGHT,
  type HaloDockTab,
  haloDockSelection,
  haloTabBarHeight,
} from "./halo-phone-tabs";
import { HaloAnimatedTabButton, HaloTabBarBackdrop } from "./haloTabButtonMotion.halo";
import { NAVIGATION_TAB_ICONS, WORKSPACE_TAB_LABELS } from "./navigation-tabs";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";

// The bar only draws on iPhone; the Android names just satisfy the shared symbol type.
const SELECTED_ICONS: Partial<Record<string, AppSymbolName>> = {
  threads: { ios: "text.bubble.fill", android: "chat" },
  workspace: { ios: "square.grid.2x2.fill", android: "folder" },
};

/** Halo's iPhone tab bar: a translucent edge-darkening row along the bottom edge, with a pill behind the open tab. */
export function HaloPhoneTabBar(props?: {
  readonly showBackdrop?: boolean | undefined;
  readonly surface?: "screen" | "drawer" | undefined;
  readonly selectedOverride?: HaloDockTab | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const settingsOpen = useWorkspaceTabControls()?.settingsOpen ?? false;
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  const pendingProviderUpdates = useAtomValue(pendingHaloProviderUpdateCountAtom);
  const selected = props?.selectedOverride ?? haloDockSelection(selectedTab, settingsOpen);
  const height = haloTabBarHeight(insets.bottom);
  const showBackdrop = props?.showBackdrop ?? true;
  return (
    <View
      accessibilityRole="tabbar"
      className="absolute inset-x-0 bottom-0 flex-row px-6"
      style={{ height, paddingBottom: height - HALO_TAB_ROW_HEIGHT }}
    >
      {showBackdrop ? (
        <HaloTabBarBackdrop selected={selected} height={height} surface={props?.surface} />
      ) : null}
      {HALO_PHONE_DOCK_TABS.map((tab) => {
        const active = tab === selected;
        const icon =
          tab === "settings"
            ? "gearshape"
            : active
              ? (SELECTED_ICONS[tab] ?? NAVIGATION_TAB_ICONS[tab])
              : NAVIGATION_TAB_ICONS[tab];
        const settingsBadge = tab === "settings" && pendingProviderUpdates > 0;
        const accessibilityLabel =
          tab === "settings"
            ? settingsBadge
              ? gt`Settings, ${plural(
                  { count: pendingProviderUpdates },
                  {
                    one: part`${{ count: pendingProviderUpdates }} provider update available`,
                    other: part`${{ count: pendingProviderUpdates }} provider updates available`,
                  },
                )}`
              : gt`Settings`
            : m(WORKSPACE_TAB_LABELS[tab]);
        return (
          <HaloAnimatedTabButton
            key={tab}
            tab={tab}
            active={active}
            badge={settingsBadge}
            accessibilityLabel={accessibilityLabel}
            onPress={() => selectTab(tab)}
          >
            <SymbolView
              name={icon}
              size={21}
              tintColorClassName={active ? "accent-foreground" : "accent-foreground-muted"}
            />
          </HaloAnimatedTabButton>
        );
      })}
    </View>
  );
}
