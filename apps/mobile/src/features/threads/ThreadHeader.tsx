import { useGT, useMessages } from "gt-react-native";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue, RegistryContext } from "@effect/atom-react";
import { useState, use, useEffect } from "react";
import { View, Platform } from "react-native";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { mobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter, useNowMinuteMs } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";

import { AppBar } from "../../components/ui/AppBar";
import { Toolbar } from "../../components/ui/Toolbar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import {
  needsModelHeaderUsageRefresh,
  selectModelHeaderUsageWindow,
} from "../usage/modelHeaderUsage";
import { limitsRefreshReadyAtom } from "../usage/limitsRefreshReady.halo";
import { refreshEnvironmentLimits } from "../usage/usageLimitsRefresh";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { ThreadHeaderTitle } from "./ThreadHeaderTitle";
import { ThreadHeaderUsageRing } from "./ThreadHeaderUsageRing";
import { useRememberOpenedChatModel } from "../chats/useRememberOpenedChatModel.halo";
import { openUsageLimitsQuickSheet } from "../usage/usageLimitsQuickSheet.halo";
import { haloThreadHeaderMenus } from "./threadHeader.halo";
import { useThreadServersMenu } from "./useThreadServersMenu";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly environmentLabel?: string | null | undefined;
  readonly projectTitle?: string | null | undefined;
  readonly providers?: readonly ServerProvider[] | undefined;
  readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly onPressTitle?: (() => void) | undefined;
  readonly titleAccessibilityHint?: string | undefined;
  readonly extraMenuItems?: ReadonlyArray<AppBarMenuItem> | undefined;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const m = useMessages();
  const now = useNowMinuteMs();
  const registry = use(RegistryContext);
  const goBack = useWorkspaceBackNavigation();
  const { layout, toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const environmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const isConnected = environmentRuntime?.connectionState === "connected";
  const limitsRefreshReady = useAtomValue(limitsRefreshReadyAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const hiddenUsageLimitWindows = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.hiddenUsageLimitWindows
    : undefined;
  const hiddenWindows =
    hiddenUsageLimitWindows && hiddenUsageLimitWindows.length > 0
      ? new Set(hiddenUsageLimitWindows)
      : undefined;
  useRememberOpenedChatModel(environmentId, props.modelSelection);
  const effectiveProviders = props.providers ?? serverConfig?.providers;
  const effectiveUsageLimitSources = props.usageLimitSources ?? serverConfig?.usageLimitSources;
  const usage = selectModelHeaderUsageWindow(effectiveProviders, props.modelSelection, now, {
    usageLimitSources: effectiveUsageLimitSources,
    hiddenWindows,
  });
  const refreshMinute = needsModelHeaderUsageRefresh(
    effectiveProviders,
    props.modelSelection,
    now,
    { usageLimitSources: effectiveUsageLimitSources, hiddenWindows },
  )
    ? now
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches missing or expired usage limits when a thread opens so the header usage ring stays populated
  useEffect(() => {
    if (!limitsRefreshReady || refreshMinute === null || !props.gitControls.environmentId) return;
    void refreshEnvironmentLimits(registry, environmentId, { automatic: true });
  }, [environmentId, limitsRefreshReady, refreshMinute, props.gitControls.environmentId, registry]);

  const usageRing = (
    <ThreadHeaderUsageRing
      percent={usage?.percent ?? null}
      windowLabel={usage?.windowLabel}
      driver={usage?.driver}
      onPress={() => openUsageLimitsQuickSheet(navigation)}
    />
  );
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const openWorkspaceOverview =
    !props.draft && props.gitControls.environmentId && props.gitControls.threadId
      ? () =>
          navigation.navigate("ThreadWorkspaceOverview", {
            environmentId: props.gitControls.environmentId,
            threadId: props.gitControls.threadId,
          })
      : undefined;
  const workspaceItem = openWorkspaceOverview
    ? {
        id: "workspace",
        title: gt`Workspace`,
        icon: "square.grid.2x2",
        onPress: openWorkspaceOverview,
      }
    : null;
  const serversMenu = useThreadServersMenu(
    {
      environmentId,
      threadId: ThreadId.make(props.gitControls.threadId),
    },
    terminalMenu !== null,
  );
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const titleNow = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, titleNow);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(titleNow);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const settle = { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : settle;
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
    if (menu.settleSnoozed) {
      titleMenu.push({
        id: "settleThread",
        ...settle,
        onPress: () => void triage.settleThread(thread),
      });
    }
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [];
  if (props.hasThreadCwd) {
    actions.push({
      accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      separateBackground: false,
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, atomCommandFailureMessage(result, m));
        }
      },
    });
  }
  const threadMenu = props.activityMenu
    ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
    : gitMenu;
  const terminalMenuWithServers =
    terminalMenu && serversMenu
      ? { ...terminalMenu, items: [...terminalMenu.items, serversMenu] }
      : terminalMenu;
  const menus = [threadMenu, terminalMenuWithServers].filter(
    (menu): menu is AppBarMenu => menu !== null,
  );
  // Halo's title opens Workspace, so the thread title actions join the thread menu.
  const extraMenuItems = [...(props.extraMenuItems ?? []), ...titleMenu];
  const splitGitMenu =
    extraMenuItems.length > 0 || workspaceItem
      ? {
          ...threadMenu,
          items: [
            ...extraMenuItems,
            ...threadMenu.items,
            ...(workspaceItem ? [workspaceItem] : []),
          ],
        }
      : threadMenu;
  const splitMenus = terminalMenuWithServers
    ? [splitGitMenu, terminalMenuWithServers]
    : [splitGitMenu];
  const compactMenu: AppBarMenu = {
    title: gt`More actions`,
    icon: "ellipsis",
    separateBackground: true,
    items: [
      ...extraMenuItems,
      ...(workspaceItem ? [workspaceItem] : []),
      ...actions.map((action) => ({
        id: action.accessibilityLabel,
        title: action.accessibilityLabel,
        icon: String(action.icon),
        subtitle: action.subtitle,
        disabled: action.disabled,
        selected: action.selected,
        onPress: action.onPress,
      })),
      ...menus.map((menu) => ({
        id: menu.title,
        title: menu.title,
        icon: String(menu.icon),
        items: menu.items,
      })),
    ],
  };

  const branchName = props.gitControls.currentBranch ?? null;
  const titleOnPress = props.onPressTitle ?? openWorkspaceOverview;
  const titleAccessibilityHint = props.onPressTitle
    ? props.titleAccessibilityHint
    : openWorkspaceOverview
      ? gt`Opens workspace details`
      : undefined;
  const headerTitle = (
    <ThreadHeaderTitle
      title={props.title}
      statusSubtitle={props.subtitle || null}
      statusAccent={props.subtitleAccent === true}
      environmentLabel={props.environmentLabel}
      projectTitle={props.projectTitle}
      branchName={branchName}
      isConnected={isConnected}
      onPress={titleOnPress}
      accessibilityHint={titleAccessibilityHint}
    />
  );

  const bar = (
    <AppBar
      title={props.title}
      titleContent={headerTitle}
      compactTitle
      subtitle={props.subtitle}
      optionsVersion={[
        props.title,
        props.subtitle,
        props.subtitleAccent === true,
        props.environmentLabel ?? null,
        props.projectTitle ?? null,
        branchName,
        isConnected,
        usage?.percent ?? null,
        usage?.windowLabel ?? null,
        usage?.driver ?? null,
        titleOnPress !== undefined,
      ]}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={layout.usesSplitView ? actions : undefined}
      menus={haloThreadHeaderMenus({
        usesSplitView: layout.usesSplitView,
        splitMenus,
        compactMenu,
      })}
      trailingBeforeMenus={Platform.OS === "ios" ? undefined : usageRing}
      // iOS lays out trailing bar items right to left, so after the menu puts the ring to its left.
      trailing={
        usageRing && Platform.OS === "ios" ? (
          <Toolbar.Custom>{usageRing}</Toolbar.Custom>
        ) : undefined
      }
      hideBottomBorder
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}
