import type { ServerProvider } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { DrawerOrganization } from "../../persistence/mobile-preferences";
import { ThreadHeaderUsageRing } from "../threads/ThreadHeaderUsageRing";

/** The Chats header's organize menu, search and usage ring, sharing one glass capsule. */
export function HaloChatsHeaderActions(props: {
  readonly percent: number | null;
  readonly windowLabel?: string | undefined;
  readonly driver?: ServerProvider["driver"] | undefined;
  readonly onOpenUsage: () => void;
  readonly onSearch: () => void;
  readonly organization: DrawerOrganization;
  readonly automationOnly: boolean;
  readonly organizations: ReadonlyArray<{
    readonly id: DrawerOrganization;
    readonly title: string;
    readonly icon: string;
  }>;
  readonly onOrganize: (organization: DrawerOrganization) => void;
  readonly onToggleAutomations: () => void;
}) {
  const gt = useGT();
  return (
    <View style={styles.row}>
      <Menu
        title={gt`Organize chats`}
        actions={[
          ...props.organizations.map((option) => ({
            id: option.id,
            title: option.title,
            image: option.icon,
            state:
              !props.automationOnly && option.id === props.organization
                ? ("on" as const)
                : ("off" as const),
          })),
          {
            id: "automations",
            title: gt`Automations`,
            image: "clock",
            state: props.automationOnly ? "on" : "off",
          },
        ]}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "automations") props.onToggleAutomations();
          else props.onOrganize(nativeEvent.event as DrawerOrganization);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.automationOnly ? gt`Automations` : gt`Organize chats`}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        >
          <HeaderSymbol name={props.automationOnly ? "clock" : "ellipsis"} />
        </Pressable>
      </Menu>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Search threads`}
        onPress={props.onSearch}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <HeaderSymbol name="magnifyingglass" />
      </Pressable>
      <ThreadHeaderUsageRing
        percent={props.percent}
        windowLabel={props.windowLabel}
        driver={props.driver}
        onPress={props.onOpenUsage}
      />
    </View>
  );
}

function HeaderSymbol(props: { readonly name: AppSymbolName }) {
  return <SymbolView name={props.name} size={20} tintColorClassName="accent-header-foreground" />;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    height: 44,
  },
  button: {
    width: 34,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.6,
  },
});
