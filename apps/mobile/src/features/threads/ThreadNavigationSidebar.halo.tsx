import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { threadListRowsAreEqual } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useLocale } from "gt-react-native";
import { use, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import type { DrawerOrganization } from "../../persistence/mobile-preferences";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { useHomeListOptions } from "../home/home-list-options";
import { sortHomeProjectScopes, type HomeProjectScope } from "../home/homeThreadList";
import { WorkspaceSidebarColumn } from "../layout/workspace/WorkspaceSidebarColumn";
import { useProjectPin } from "../projects/useProjectPin";
import { openSettings } from "../settings/settings-navigation";
import type { OpenThread } from "../home/HostPressurePill";
import {
  chronologicalDrawerItems,
  drawerListOptions,
  drawerProjectItems,
  showDrawerProjectGroups,
  type DrawerDateBucket,
  type DrawerProjectItem,
} from "./drawer-project-items";
import { LiveActivityVisibleContext } from "./live-activity-dots";
import { useHaloChatListOnScreen } from "./haloChatListOnScreen.halo";
import { LiveAgentRow, useLiveAgentRows } from "./liveAgentRow.halo";
import {
  liveAgentListItemsAreEqual,
  withLiveAgentRows,
  type LiveAgentListItem,
} from "./liveAgentRows.halo";
import { ThreadListShowMoreRow } from "./thread-list-items";
import { isThreadListRowItem, type ThreadListRowItem } from "./threadList";
import type { ThreadListShelfSpacerItem } from "./thread-list-shelf-anchor";
import { useDrawerHistory } from "./use-drawer-history";

export interface HaloThreadNavigationSidebarProps {
  readonly showProjectGroups?: boolean;
  readonly automationOnly?: boolean;
  readonly expandedProjects?: ReadonlySet<string>;
  readonly onToggleProject?: (key: string) => void;
  readonly collapsedSections?: ReadonlySet<string>;
  readonly onToggleSection?: (key: string) => void;
  /** How the iPhone Chat tab lists conversations; defaults to inside their projects. */
  readonly organization?: DrawerOrganization;
  readonly phoneDrawer?: boolean;
  readonly onNewChatInProject?: (project: HomeProjectScope) => void;
  /** Room the iPhone Chat tab keeps under the list for its chat bar and tab bar. */
  readonly listBottomInset?: number;
}

interface HaloSidebarHostProps extends HaloThreadNavigationSidebarProps {
  readonly width: number;
  readonly visible: boolean;
  readonly searchQuery: string;
  readonly onOpenThread: OpenThread;
}

/** Halo's iPhone chat list adds project, date, and history rows to upstream's sidebar list. */
// Mirrors ThreadNavigationSidebar's row union; importing it from there would cycle with this module.
type SidebarListItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | {
      readonly type: "list-show-more";
      readonly key: string;
      readonly hiddenCount: number;
      readonly state?: "loading" | "failed";
    };

type HaloSidebarListItem = SidebarListItem | DrawerProjectItem | LiveAgentListItem;

/** A thread row the iPhone chat list shows inside a project folder is indented under it. */
export interface HaloSidebarRenderInfo {
  readonly item: SidebarListItem;
  readonly placement?: "project";
}

function isOriginalSidebarListItem(item: HaloSidebarListItem): item is SidebarListItem {
  return !item.type.startsWith("drawer-");
}

export const EMPTY_ENVIRONMENT_IDS: ReadonlyArray<EnvironmentId> = [];
const EMPTY_DRAWER_SCOPES: ReadonlyArray<HomeProjectScope> = [];

/** A hidden list stops its live activity animations. */
export function HaloThreadNavigationSidebarColumn(props: {
  readonly width: number;
  readonly visible: boolean;
  readonly showProjectGroups?: boolean;
  readonly children: ReactNode;
}) {
  const hostVisible = use(LiveActivityVisibleContext);
  const onScreen = useHaloChatListOnScreen(props.visible);
  return (
    <LiveActivityVisibleContext value={hostVisible && onScreen}>
      <WorkspaceSidebarColumn width={props.width} compact={props.showProjectGroups}>
        {props.children}
      </WorkspaceSidebarColumn>
    </LiveActivityVisibleContext>
  );
}

/** The iPhone chat list always lists every environment and project, whatever the saved filter. */
export function useHaloDrawerListOptions(
  availableEnvironmentIds: ReadonlySet<EnvironmentId>,
  props: HaloThreadNavigationSidebarProps,
) {
  const { options: savedOptions, ...listOptions } = useHomeListOptions(availableEnvironmentIds);
  const isProjectDrawer = props.showProjectGroups === true;
  const options = useMemo(
    () => ({
      ...drawerListOptions(savedOptions, isProjectDrawer),
      automationOnly: props.automationOnly ?? savedOptions.automationOnly,
    }),
    [savedOptions, isProjectDrawer, props.automationOnly],
  );
  return { ...listOptions, options };
}

/** Browsing the iPhone chat list shows every chat in its project or date, with no shelves to open. */
export function haloDrawerThreadListInput(
  props: HaloSidebarHostProps,
  shelves: {
    readonly settledVisibleCount: number;
    readonly workingShelfEnabled: boolean;
    readonly snoozedShelfExpanded: boolean;
    readonly settledShelfExpanded: boolean;
  },
): {
  readonly settledLimit?: number;
  readonly workingShelfEnabled?: boolean;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly deferOlderSettled?: boolean;
  readonly flatThreadGroups?: boolean;
} {
  const browseDrawer = showDrawerProjectGroups(
    props.showProjectGroups === true && !props.automationOnly,
    props.searchQuery,
  );
  const showProjects = browseDrawer && (props.organization ?? "project") === "project";
  return {
    settledLimit: showProjects ? Number.POSITIVE_INFINITY : shelves.settledVisibleCount,
    workingShelfEnabled: !browseDrawer && shelves.workingShelfEnabled,
    snoozedShelfExpanded: showProjects || shelves.snoozedShelfExpanded,
    settledShelfExpanded: showProjects || (!browseDrawer && shelves.settledShelfExpanded),
    deferOlderSettled: props.showProjectGroups === true && !props.automationOnly,
    flatThreadGroups: browseDrawer || props.automationOnly === true,
  };
}

export function HaloSidebarEmptyMessage(props: {
  readonly loading: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View
      className={cn(
        "flex-row items-center gap-2 py-4",
        Platform.OS === "android" ? "justify-center px-4" : "px-2",
      )}
    >
      {props.loading ? (
        <AppActivityIndicator size="small" colorClassName="accent-drawer-foreground-muted" />
      ) : null}
      <Text
        className={
          Platform.OS === "android"
            ? "text-center text-sm text-drawer-foreground-muted"
            : "text-sm text-drawer-foreground-muted"
        }
      >
        {props.children}
      </Text>
    </View>
  );
}

export function HaloSidebarClearSearch(props: {
  readonly visible: boolean;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  if (!props.visible) return null;
  return (
    <View className={Platform.OS === "android" ? "self-center" : "px-2"}>
      <Button tone="secondary" size="compact" label={gt`Clear search`} onPress={props.onClear} />
    </View>
  );
}

function drawerItemsAreEqual(previous: HaloSidebarListItem, item: HaloSidebarListItem): boolean {
  if (previous.type === "drawer-agent" && item.type === "drawer-agent") {
    return liveAgentListItemsAreEqual(previous, item);
  }
  if (previous.type === "drawer-project" && item.type === "drawer-project") {
    return (
      previous.key === item.key &&
      previous.title === item.title &&
      previous.pinned === item.pinned &&
      previous.expanded === item.expanded &&
      previous.count === item.count
    );
  }
  if (
    (previous.type === "drawer-project-thread" && item.type === "drawer-project-thread") ||
    (previous.type === "drawer-chrono-thread" && item.type === "drawer-chrono-thread")
  ) {
    return previous.key === item.key && threadListRowsAreEqual(previous.item, item.item);
  }
  if (
    (previous.type === "drawer-section-label" && item.type === "drawer-section-label") ||
    (previous.type === "drawer-date-label" && item.type === "drawer-date-label") ||
    (previous.type === "drawer-project-empty" && item.type === "drawer-project-empty")
  )
    return previous.key === item.key;
  if (
    (previous.type === "drawer-project-more" && item.type === "drawer-project-more") ||
    (previous.type === "drawer-section-more" && item.type === "drawer-section-more")
  ) {
    return (
      previous.key === item.key &&
      previous.hiddenCount === item.hiddenCount &&
      previous.showingAll === item.showingAll
    );
  }
  if (previous.type === "drawer-history" && item.type === "drawer-history") {
    return (
      previous.key === item.key &&
      previous.count === item.count &&
      previous.expanded === item.expanded
    );
  }
  if (previous.type === "drawer-history-more" && item.type === "drawer-history-more") {
    return (
      previous.key === item.key &&
      previous.hiddenCount === item.hiddenCount &&
      previous.state === item.state
    );
  }
  return false;
}

/** Everything the iPhone chat list adds to upstream's sidebar: its rows, state, and list hooks. */
export function useHaloThreadNavigationDrawer(input: {
  readonly props: HaloSidebarHostProps;
  readonly listItems: readonly SidebarListItem[];
  readonly threadListItems: readonly ThreadListRowItem[];
  readonly maintainVisibleContentPosition: {
    readonly data: true;
    readonly size: true;
    readonly shouldRestorePosition: (
      item: SidebarListItem,
      index: number,
      data: ReadonlyArray<SidebarListItem>,
    ) => boolean;
  };
  readonly projectScopes: readonly HomeProjectScope[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pendingTasks: readonly PendingNewTask[];
  readonly launchingThreads: readonly EnvironmentThreadShell[];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly olderSettledCatalog: Parameters<typeof useDrawerHistory>[0]["catalog"];
  readonly now: string;
  readonly selectedThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
}) {
  const { props, listItems, threadListItems, maintainVisibleContentPosition, now } = input;
  const gt = useGT();
  const locale = useLocale();
  const navigation = useNavigation();
  const browseDrawer = showDrawerProjectGroups(
    props.showProjectGroups === true && !props.automationOnly,
    props.searchQuery,
  );
  const organization = props.organization ?? "project";
  const showProjects = browseDrawer && organization === "project";
  const phoneDrawer = props.phoneDrawer === true;
  const onScreen = useHaloChatListOnScreen(props.visible);

  const [localExpandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const expandedProjects = props.expandedProjects ?? localExpandedProjects;
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const [localCollapsedDrawerSections, setCollapsedDrawerSections] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const collapsedDrawerSections = props.collapsedSections ?? localCollapsedDrawerSections;

  // Upstream's anchor doesn't know Halo's project rows; a list holding them never anchors.
  const contentPosition = {
    ...maintainVisibleContentPosition,
    shouldRestorePosition: (
      item: HaloSidebarListItem,
      index: number,
      data: ReadonlyArray<HaloSidebarListItem>,
    ) =>
      data === listItems &&
      isOriginalSidebarListItem(item) &&
      maintainVisibleContentPosition.shouldRestorePosition(item, index, listItems),
  };

  const drawerScopes = useMemo(
    () =>
      showProjects
        ? sortHomeProjectScopes({
            scopes: input.projectScopes.filter((scope) => !scope.archived),
            threads: input.threads,
            pendingTasks: input.pendingTasks,
            projectSortOrder: "updated_at",
          })
        : EMPTY_DRAWER_SCOPES,
    [showProjects, input.projectScopes, input.threads, input.pendingTasks],
  );
  const drawerScopeByKey = useMemo(
    () => new Map(drawerScopes.map((scope) => [scope.key, scope] as const)),
    [drawerScopes],
  );
  const drawerHistory = useDrawerHistory({
    visible: props.visible && showProjects,
    scopes: drawerScopes,
    expandedProjects,
    settlementEnvironmentIds: input.settlementEnvironmentIds,
    threads: input.launchingThreads,
    items: threadListItems,
    catalog: input.olderSettledCatalog,
  });
  // Browsing the iPhone chat list shows each chat's running agents under it; search does not.
  const liveAgents = useLiveAgentRows(
    phoneDrawer &&
      (browseDrawer || props.automationOnly === true) &&
      props.searchQuery.trim() === "",
    onScreen,
  );

  const items = useMemo<readonly HaloSidebarListItem[]>(() => {
    const isSelectedChat = (item: ThreadListRowItem) =>
      item.type === "list-thread" &&
      scopedThreadKey(item.item.thread.environmentId, item.item.thread.id) ===
        input.selectedThreadKey;
    let baseItems: readonly HaloSidebarListItem[] = listItems;
    if (showProjects) {
      baseItems = drawerProjectItems(
        drawerScopes,
        threadListItems,
        expandedProjects,
        showAll,
        isSelectedChat,
        drawerHistory.history,
      );
    } else if (browseDrawer) {
      baseItems = [
        ...chronologicalDrawerItems(
          threadListItems,
          new Date(now),
          organization === "priority",
          collapsedDrawerSections,
          showAll,
          isSelectedChat,
        ),
        ...threadListItems.filter(
          (item) =>
            item.type === "list-snoozed-shelf" ||
            (item.type === "list-thread" && item.item.snoozed),
        ),
      ];
    }
    return withLiveAgentRows(baseItems, liveAgents, (item) => {
      const thread =
        item.type === "list-thread"
          ? item
          : (item.type === "drawer-project-thread" || item.type === "drawer-chrono-thread") &&
              item.item.type === "list-thread"
            ? item.item
            : null;
      if (thread === null) return null;
      const shell = thread.item.thread;
      return {
        key: scopedThreadKey(shell.environmentId, shell.id),
        title: shell.title,
        indented: item.type === "drawer-project-thread",
      };
    });
  }, [
    listItems,
    showProjects,
    browseDrawer,
    drawerScopes,
    threadListItems,
    expandedProjects,
    showAll,
    input.selectedThreadKey,
    drawerHistory.history,
    now,
    organization,
    collapsedDrawerSections,
    liveAgents,
  ]);
  const shortcutItems = useMemo(
    () =>
      browseDrawer
        ? items.flatMap((item) =>
            item.type === "drawer-project-thread" || item.type === "drawer-chrono-thread"
              ? [item.item]
              : isThreadListRowItem(item)
                ? [item]
                : [],
          )
        : threadListItems,
    [browseDrawer, items, threadListItems],
  );

  const { canPin, togglePin } = useProjectPin();
  const dateBucketLabel = (bucket: DrawerDateBucket) => {
    switch (bucket.kind) {
      case "today":
        return gt`Today`;
      case "yesterday":
        return gt`Yesterday`;
      case "week":
        return gt`Previous 7 days`;
      case "month":
        return gt`Previous 30 days`;
      case "older":
        return gt({ context: "date heading for older chats" })`Older`;
      case "calendar":
        return new Date(bucket.year, bucket.month).toLocaleDateString(locale, {
          month: "long",
          ...(bucket.year === new Date(now).getFullYear() ? {} : { year: "numeric" }),
        });
    }
  };

  const toggleShowAll = (key: string) =>
    setShowAll((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const forgetShowAll = (key: string) => {
    if (showAll.has(key)) toggleShowAll(key);
  };

  const toggleProject = (key: string) => {
    if (expandedProjects.has(key)) drawerHistory.close(key);
    if (expandedProjects.has(key)) forgetShowAll(key);
    if (props.onToggleProject) {
      props.onToggleProject(key);
      return;
    }
    setExpandedProjects((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const sectionLabels = {
    pinned: gt`Pinned`,
    projects: gt`Projects`,
    standalone: gt`Standalone chats`,
    priority: gt`Priority`,
  };
  const renderCollapsibleDrawerHeading = (key: string, label: string, prominent: boolean) => {
    const expanded = !collapsedDrawerSections.has(key);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={() => {
          if (expanded) forgetShowAll(key);
          if (props.onToggleSection) {
            props.onToggleSection(key);
            return;
          }
          setCollapsedDrawerSections((current) => {
            const next = new Set(current);
            if (!next.delete(key)) next.add(key);
            return next;
          });
        }}
        className={cn(
          "min-h-11 flex-row items-center gap-2 px-3 active:opacity-60",
          prominent && "mt-2",
        )}
      >
        <Text className="font-t3-medium text-base text-drawer-foreground-muted">{label}</Text>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={11}
          tintColorClassName="accent-drawer-foreground-muted"
        />
      </Pressable>
    );
  };
  const renderShowMoreRow = (
    key: string,
    groupKey: string,
    hiddenCount: number,
    showingAll: boolean,
    indented: boolean,
  ) => (
    <Pressable
      testID={key}
      accessibilityRole="button"
      onPress={() => toggleShowAll(groupKey)}
      className={cn(
        phoneDrawer ? "min-h-[52px]" : "min-h-11",
        "justify-center pr-3 active:opacity-60",
        indented ? "pl-10" : "pl-3",
      )}
    >
      <Text className={cn(phoneDrawer ? "text-base" : "text-sm", "text-drawer-foreground-muted")}>
        {showingAll ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
      </Text>
    </Pressable>
  );
  const renderDrawerItem = (
    item: DrawerProjectItem | LiveAgentListItem,
    renderListItem: (info: HaloSidebarRenderInfo) => ReactNode,
  ): ReactNode => {
    switch (item.type) {
      case "drawer-section-label":
        // Date and Priority views fold their Pinned section like their other headings.
        if (item.section === "priority" || (item.section === "pinned" && !showProjects)) {
          return renderCollapsibleDrawerHeading(item.key, sectionLabels[item.section], true);
        }
        return (
          <Text
            className={cn(
              "px-3 font-t3-medium text-drawer-foreground-muted",
              phoneDrawer ? "pb-1.5 pt-6 text-base" : "pb-1 pt-4 text-xs",
            )}
          >
            {sectionLabels[item.section]}
          </Text>
        );
      case "drawer-date-label":
        return renderCollapsibleDrawerHeading(item.key, dateBucketLabel(item.bucket), false);
      case "drawer-project": {
        const scope = drawerScopeByKey.get(item.projectKey);
        const pinAllowed = scope !== undefined && canPin(scope);
        return (
          <View
            testID={item.key}
            className={cn(phoneDrawer ? "min-h-[52px]" : "min-h-11", "flex-row items-center")}
          >
            <Menu
              style={{ flex: 1 }}
              shouldOpenOnLongPress
              title={item.title}
              actions={[
                ...(props.onNewChatInProject
                  ? [{ id: "new-chat", title: gt`New chat`, image: "square.and.pencil" }]
                  : []),
                ...(pinAllowed
                  ? [
                      {
                        id: "pin",
                        title: item.pinned ? gt`Unpin project` : gt`Pin project`,
                        image: item.pinned ? "pin.slash" : "pin",
                      },
                    ]
                  : []),
              ]}
              onPressAction={({ nativeEvent }) => {
                if (!scope) return;
                if (nativeEvent.event === "new-chat") props.onNewChatInProject?.(scope);
                if (nativeEvent.event === "pin") void togglePin(scope);
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: item.expanded }}
                accessibilityLabel={
                  item.pinned
                    ? gt`${{ project: item.title }}, pinned, ${plural(
                        { count: item.count },
                        {
                          "=0": "no chats",
                          one: part`${{ count: item.count }} chat`,
                          other: part`${{ count: item.count }} chats`,
                        },
                      )}`
                    : gt`${{ project: item.title }}, ${plural(
                        { count: item.count },
                        {
                          "=0": "no chats",
                          one: part`${{ count: item.count }} chat`,
                          other: part`${{ count: item.count }} chats`,
                        },
                      )}`
                }
                accessibilityHint={gt`Shows this project's chats. Touch and hold for more.`}
                onPress={() => toggleProject(item.projectKey)}
                className={cn(
                  phoneDrawer ? "min-h-[52px]" : "min-h-11",
                  "flex-row items-center pl-3 active:opacity-60",
                )}
              >
                <SymbolView
                  name={item.expanded ? "folder.fill" : "folder"}
                  size={phoneDrawer ? 20 : 15}
                  tintColorClassName="accent-drawer-foreground-muted"
                />
                <Text
                  className={cn("ml-3 flex-1", phoneDrawer ? "text-lg" : "text-sm")}
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                <View className="ml-2 flex-row items-center gap-1.5">
                  {item.pinned ? (
                    <SymbolView
                      name="pin"
                      size={phoneDrawer ? 14 : 11}
                      tintColorClassName="accent-drawer-foreground-muted"
                    />
                  ) : null}
                  {item.count > 0 ? (
                    <Text
                      className={cn(
                        "tabular-nums text-drawer-foreground-muted",
                        phoneDrawer ? "text-sm" : "text-xs",
                      )}
                    >
                      {item.count}
                    </Text>
                  ) : null}
                  <SymbolView
                    name={item.expanded ? "chevron.down" : "chevron.right"}
                    size={phoneDrawer ? 12 : 10}
                    tintColorClassName="accent-drawer-foreground-muted"
                  />
                </View>
              </Pressable>
            </Menu>
            {props.onNewChatInProject && scope ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`New chat in ${{ project: item.title }}`}
                onPress={() => props.onNewChatInProject?.(scope)}
                hitSlop={4}
                className={cn(
                  phoneDrawer ? "h-12 w-12" : "h-11 w-11",
                  "items-center justify-center active:opacity-60",
                )}
              >
                <SymbolView
                  name="square.and.pencil"
                  size={phoneDrawer ? 19 : 15}
                  tintColorClassName="accent-drawer-foreground-muted"
                />
              </Pressable>
            ) : null}
          </View>
        );
      }
      case "drawer-project-thread":
        return (
          <View testID={item.key}>{renderListItem({ item: item.item, placement: "project" })}</View>
        );
      case "drawer-project-empty":
        return (
          <View
            testID={item.key}
            className={cn(phoneDrawer ? "min-h-[44px]" : "min-h-10", "justify-center pl-10 pr-3")}
          >
            <Text
              className={cn(phoneDrawer ? "text-base" : "text-sm", "text-drawer-foreground-muted")}
            >
              {gt`No chats yet`}
            </Text>
          </View>
        );
      case "drawer-chrono-thread":
        return <View testID={item.key}>{renderListItem({ item: item.item })}</View>;
      case "drawer-agent":
        return <LiveAgentRow item={item} onOpenThread={props.onOpenThread} />;
      case "drawer-history":
        return (
          <Pressable
            testID={item.key}
            accessibilityRole="button"
            accessibilityState={{ expanded: item.expanded }}
            accessibilityLabel={gt`History, ${{ count: item.count }}`}
            onPress={() => drawerHistory.toggle(item.projectKey)}
            className="min-h-11 flex-row items-center gap-2 pl-10 pr-3 active:opacity-60"
          >
            <SymbolView
              name={item.expanded ? "chevron.down" : "chevron.right"}
              size={12}
              tintColorClassName="accent-drawer-foreground-muted"
            />
            <Text className="flex-1 text-base text-drawer-foreground-muted">
              {gt({ context: "completed chat history section" })`History`}
            </Text>
            <Text className="text-sm tabular-nums text-drawer-foreground-muted">{item.count}</Text>
          </Pressable>
        );
      case "drawer-history-more":
        return (
          <View className="pl-7">
            <ThreadListShowMoreRow
              pane="sidebar"
              phoneDrawer={phoneDrawer}
              hiddenCount={item.hiddenCount}
              {...(item.state === undefined ? {} : { state: item.state })}
              onPress={drawerHistory.showMore}
            />
          </View>
        );
      case "drawer-project-more":
        return renderShowMoreRow(
          item.key,
          item.projectKey,
          item.hiddenCount,
          item.showingAll,
          true,
        );
      case "drawer-section-more":
        return renderShowMoreRow(
          item.key,
          item.sectionKey,
          item.hiddenCount,
          item.showingAll,
          false,
        );
    }
  };

  const projectContext = (scopeKey: string) => {
    const project = input.projectByKey.get(scopeKey) ?? null;
    return project?.isScratch
      ? null
      : (input.projectDisplayNameByKey.get(scopeKey) ?? project?.title ?? null);
  };

  return {
    phoneDrawer,
    items,
    contentPosition,
    shortcutItems,
    extraData: { expandedProjects, showAll, collapsedDrawerSections, phoneDrawer },
    openNewEnvironment: () => openSettings(navigation, "SettingsEnvironmentNew"),
    renderItem:
      (renderListItem: (info: HaloSidebarRenderInfo) => ReactNode) =>
      ({ item }: { readonly item: HaloSidebarListItem }) =>
        isOriginalSidebarListItem(item)
          ? renderListItem({ item })
          : renderDrawerItem(item, renderListItem),
    itemsAreEqual:
      (upstream: (previous: SidebarListItem, item: SidebarListItem) => boolean) =>
      (previous: HaloSidebarListItem, item: HaloSidebarListItem) =>
        isOriginalSidebarListItem(previous) && isOriginalSidebarListItem(item)
          ? upstream(previous, item)
          : drawerItemsAreEqual(previous, item),
    getItemType: (upstream: (item: SidebarListItem) => string) => (item: HaloSidebarListItem) =>
      isOriginalSidebarListItem(item)
        ? upstream(item)
        : item.type === "drawer-project-thread" || item.type === "drawer-chrono-thread"
          ? `${item.type}:${item.item.type}`
          : item.type,
    /** Drawer rows take one line; outside a folder they name their environment and project. */
    threadRowProps: (thread: EnvironmentThreadShell, placement: "project" | undefined) => {
      if (!browseDrawer) return { phoneDrawer };
      if (placement === "project") return { phoneDrawer, compact: "indented" as const };
      return {
        phoneDrawer,
        compact: "flush" as const,
        compactContext: projectContext(scopedProjectKey(thread.environmentId, thread.projectId)),
        environmentLabel: input.environmentLabelsById.get(thread.environmentId) ?? null,
      };
    },
    pendingRowProps: (pendingTask: PendingNewTask) => {
      if (!browseDrawer || showProjects) return { phoneDrawer };
      return {
        phoneDrawer,
        compactContext: projectContext(
          scopedProjectKey(pendingTask.environmentId, pendingTask.projectId),
        ),
        environmentLabel: input.environmentLabelsById.get(pendingTask.environmentId) ?? null,
      };
    },
  };
}
