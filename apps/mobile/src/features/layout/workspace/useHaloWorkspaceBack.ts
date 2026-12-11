import { useGT } from "gt-react-native";

import { withNativeGlassHeaderItem } from "../native-glass-header-items";
import { HALO_PHONE_TABS } from "./halo-phone-tabs-platform";
import type { NavigationTab } from "./navigation-tab-order";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

/** Pull requests open from Settings on iPhone. */
export function useHaloWorkspaceBackHeaderItems(selected: NavigationTab, settingsOpen: boolean) {
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  if (!HALO_PHONE_TABS || settingsOpen || selected !== "pullRequests") return [];
  return [
    withNativeGlassHeaderItem({
      type: "button" as const,
      identifier: "halo-workspace-back",
      accessibilityLabel: gt`Settings`,
      label: gt`Settings`,
      icon: { type: "sfSymbol" as const, name: "chevron.left" },
      onPress: () => selectTab("settings"),
    }),
  ];
}
