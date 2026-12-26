import { useAtomValue } from "@effect/atom-react";
import { CommonActions, useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, type TextInputInstance, useWindowDimensions, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { SearchField } from "../../components/ui/SearchField";
import { Toolbar } from "../../components/ui/Toolbar";
import type { DrawerOrganization, Preferences } from "../../persistence/mobile-preferences";
import { useProjects } from "../../state/entities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useHomeRouteVisible } from "../home/home-route-visibility";
import { WorkspaceThreadSidebar } from "../layout/workspace/WorkspaceThreadSidebar";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import { useBarInset } from "../../components/ui/useBarInset";
import { HaloChatsHeaderActions } from "./HaloChatsHeaderActions.halo";
import {
  HaloChatListOnScreenContext,
  useHeldWhileHidden,
} from "../threads/haloChatListOnScreen.halo";
import { armNewChatAutoFocus } from "../threads/newChatAutoFocus.halo";
import { openUsageLimitsQuickSheet } from "../usage/usageLimitsQuickSheet.halo";
import { toggleRememberedKey } from "./chatTabExpansion";

const ORGANIZATIONS: ReadonlyArray<DrawerOrganization> = ["priority", "project", "chronological"];
const CHAT_BAR_HEIGHT = 52;

function preferredChatProject(preferences: Preferences | undefined) {
  return preferences?.useLastProjectForNewThreads === false
    ? undefined
    : preferences?.lastThreadProject;
}

/**
 * Floating bottom "New chat" bar, isolated from `HaloChatsScreen` so keyboard show/hide inside an
 * open chat (covering this mounted screen) and project list updates never re-render the chat list.
 */
function HaloChatsBottomBar(props: {
  readonly bottomClearance: number;
  readonly preferred: Preferences["lastThreadProject"] | undefined;
  readonly onChooseProject: () => void;
  readonly onNewChat: () => void;
}) {
  const gt = useGT();
  // Hidden for the whole keyboard animation, since the workspace's clearance follows the keyboard.
  const keyboardShown = useKeyboardState((keyboard) => keyboard.height > 0);
  const projects = useProjects();
  if (keyboardShown) return null;
  const preferred = props.preferred;
  const lastProject = preferred
    ? projects.find(
        (project) =>
          project.environmentId === preferred.environmentId &&
          project.id === preferred.projectId &&
          project.archivedAt == null,
      )
    : undefined;

  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 px-4"
      // The workspace's clearance already ends a small gap above the tab bar.
      style={{ bottom: props.bottomClearance }}
    >
      <GlassSurface
        className="flex-row items-center gap-1 px-1.5"
        style={{ height: CHAT_BAR_HEIGHT, borderRadius: CHAT_BAR_HEIGHT / 2 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Choose a project for a new chat`}
          hitSlop={4}
          onPress={props.onChooseProject}
          className="h-10 w-10 items-center justify-center rounded-full active:opacity-60"
        >
          <SymbolView name="plus" size={20} tintColorClassName="accent-icon" />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            lastProject ? gt`New chat in ${{ project: lastProject.title }}` : gt`New chat`
          }
          onPress={props.onNewChat}
          className="h-full flex-1 flex-row items-center gap-2 pr-2 active:opacity-60"
        >
          <Text
            className="min-w-0 flex-1 text-[17px] text-drawer-foreground-muted"
            numberOfLines={1}
          >
            {lastProject ? gt`New chat in ${{ project: lastProject.title }}` : gt`New chat`}
          </Text>
          <View className="h-9 w-9 items-center justify-center rounded-full bg-subtle">
            <SymbolView name="square.and.pencil" size={17} tintColorClassName="accent-icon" />
          </View>
        </Pressable>
      </GlassSurface>
    </View>
  );
}

/**
 * Halo's Chat tab on iPhone: every chat, pinned first and grouped by priority, project or date,
 * with a bar at the bottom that starts a new one.
 */
export function HaloChatsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { startNewTask, setPrimarySidebarSearchQuery } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  // An open chat covers this screen but leaves it mounted.
  const onScreen = useHomeRouteVisible();
  // Its bottom clearance follows the keyboard, so typing above would re-render the covered list.
  const workspace = useHeldWhileHidden(useWorkspaceTabControls(), onScreen);
  const barInset = useBarInset();
  const { width } = useWindowDimensions();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const organization = saved?.drawerOrganization ?? "project";
  const loaded = AsyncResult.isSuccess(preferences);
  const expandedProjects = useMemo<ReadonlySet<string>>(
    () => new Set(saved?.chatTabExpandedProjects),
    [saved?.chatTabExpandedProjects],
  );
  const collapsedSections = useMemo<ReadonlySet<string>>(
    () => new Set(saved?.chatTabCollapsedSections),
    [saved?.chatTabCollapsedSections],
  );
  const [searching, setSearching] = useState(false);
  const [automationOnly, setAutomationOnly] = useState(false);
  const searchInputRef = useRef<TextInputInstance>(null);
  const searchOpen = searching || primarySidebarSearchQuery.length > 0;
  const preferred = preferredChatProject(saved);
  const bottomClearance = workspace?.bottomClearance ?? 0;
  const barClearance = bottomClearance + CHAT_BAR_HEIGHT + 16;
  const tabsContextValue = useMemo(
    () => (workspace ? { ...workspace, bottomClearance: barClearance + 16 } : null),
    [workspace, barClearance],
  );
  const handleToggleProject = useCallback(
    (key: string) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => ({
          chatTabExpandedProjects: toggleRememberedKey(current.chatTabExpandedProjects, key),
        }),
      });
    },
    [loaded, savePreferences],
  );
  const handleToggleSection = useCallback(
    (key: string) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => ({
          chatTabCollapsedSections: toggleRememberedKey(current.chatTabCollapsedSections, key),
        }),
      });
    },
    [loaded, savePreferences],
  );
  const handleChooseProject = useCallback(
    () => navigation.dispatch(CommonActions.navigate("NewTaskProject")),
    [navigation],
  );
  const handleNewChat = useCallback(() => {
    armNewChatAutoFocus();
    startNewTask();
  }, [startNewTask]);
  const organizationTitles: Record<DrawerOrganization, string> = {
    priority: gt`Priority`,
    project: gt`By project`,
    chronological: gt`Chronological list`,
  };
  const organizationIcons: Record<DrawerOrganization, string> = {
    priority: "bell",
    project: "folder",
    chronological: "clock.arrow.circlepath",
  };

  return (
    <View className="flex-1 bg-drawer">
      <Toolbar placement="right">
        <Toolbar.Custom>
          <HaloChatsHeaderActions
            onOpenUsage={() => openUsageLimitsQuickSheet(navigation)}
            onSearch={() => {
              setSearching(true);
              searchInputRef.current?.focus();
            }}
            organization={organization}
            automationOnly={automationOnly}
            organizations={ORGANIZATIONS.map((mode) => ({
              id: mode,
              title: organizationTitles[mode],
              icon: organizationIcons[mode],
            }))}
            onOrganize={(mode) => {
              setAutomationOnly(false);
              void savePreferences({ drawerOrganization: mode });
            }}
            onToggleAutomations={() => setAutomationOnly((value) => !value)}
          />
        </Toolbar.Custom>
      </Toolbar>
      {searchOpen ? (
        // The header is transparent, so the field starts below it.
        <View
          className="flex-row items-center gap-3 px-4 pb-1"
          style={{ paddingTop: barInset + 8 }}
        >
          <View className="flex-1">
            <SearchField
              inputRef={searchInputRef}
              autoFocus
              accessibilityLabel={gt`Search threads`}
              clearAccessibilityLabel={gt`Clear search`}
              placeholder={gt({ context: "search field placeholder" })`Search`}
              value={primarySidebarSearchQuery}
              onChangeText={setPrimarySidebarSearchQuery}
              onSubmit={() => searchInputRef.current?.blur()}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => {
              setPrimarySidebarSearchQuery("");
              setSearching(false);
            }}
            className="active:opacity-60"
          >
            <Text className="text-[17px] text-primary">{gt`Cancel`}</Text>
          </Pressable>
        </View>
      ) : null}
      <HaloChatListOnScreenContext value={onScreen}>
        <WorkspaceTabsContext
          // The undo notice and host pill sit above the chat bar; on iPhone they drop 32pt below
          // the clearance they're given.
          value={tabsContextValue}
        >
          <WorkspaceThreadSidebar
            // The phone layout has no list pane width, and the column sizes itself from this.
            width={width}
            visible
            showProjectGroups
            automationOnly={automationOnly}
            phoneDrawer
            organization={organization}
            expandedProjects={expandedProjects}
            onToggleProject={handleToggleProject}
            collapsedSections={collapsedSections}
            onToggleSection={handleToggleSection}
            listBottomInset={barClearance}
          />
        </WorkspaceTabsContext>
      </HaloChatListOnScreenContext>
      <HaloChatsBottomBar
        bottomClearance={bottomClearance}
        preferred={preferred}
        onChooseProject={handleChooseProject}
        onNewChat={handleNewChat}
      />
    </View>
  );
}
