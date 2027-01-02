import { getMessages, msg, mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ThreadId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopThreadNotification,
  DesktopThreadNotificationTarget,
} from "@t3tools/contracts/ipc";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { ClientSettings } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "../hooks/useSettings";
import { resolveThreadOpenRoute } from "../lib/sideChatPane";
import { isMacPlatform, isWindowsPlatform, randomUUID } from "../lib/utils";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { environmentSummaries, environmentUnreachableAtom } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { haloThreadNotificationText } from "./threadNotificationText.halo";
import { haloWithLatestReply } from "../state/haloLatestReply.halo";
import { isThreadPoppedOut, isThreadPopoutFocused, revealThreadPopout } from "../threadPopoutStore";
import { toastManager } from "./ui/toast";
import { hasUnseenPermissionDenial } from "@t3tools/client-runtime/state/thread-settled";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { isMutedAutomationRun } from "./threadNotificationPolicy.halo";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  /** A captain or parent that answers its requests. */
  readonly underParent: boolean;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

/** The approval a notification asks for, which keeps it pending until the request resolves. */
interface NotificationRequest {
  readonly isApproval: boolean;
  readonly requestId: string | null;
}

interface PendingNotificationEntry extends NotificationRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly close: () => void;
  readonly visitedAtMs: number;
  /** Set on Windows desktop, where the notification lives in the main process. */
  readonly nativeId: string | undefined;
}

const RESTING_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** No run is working or queued, and no background work holds the last run's completion. */
const isAtRest = (thread: OrchestrationV2ThreadShell) =>
  RESTING_STATUSES.has(thread.status) && (thread.pendingBackgroundTasks ?? []).length === 0;

/** Whether the row shows a run that ended after the one in the older row. A rollback shows an earlier one. */
const hasNewerResult = (older: OrchestrationV2ThreadShell, row: OrchestrationV2ThreadShell) =>
  row.latestRunId !== older.latestRunId &&
  (row.latestRunCompletedAt?.epochMilliseconds ?? -Infinity) >
    (older.latestRunCompletedAt?.epochMilliseconds ?? -Infinity);

/** Stands in for a resting side chat's prior state once a newer result lands. */
const NOTHING_ANNOUNCED: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  /** Side chats at rest since first seen. Their rows stay underived until a new run shows. */
  readonly restingSideChats: Map<ThreadId, OrchestrationV2ThreadShell>;
  reconnecting: boolean;
  live: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

interface HaloMacNotificationBridge {
  readonly showMacNotification?: (input: {
    readonly tag: string;
    readonly title: string;
    readonly body: string;
    readonly environmentId: string;
    readonly threadId: string;
    readonly approvalRequestId?: string | null;
    readonly approveLabel?: string;
    readonly denyLabel?: string;
  }) => Promise<boolean>;
  readonly closeMacNotification?: (tag: string) => Promise<void>;
  readonly onMacNotificationEvent?: (
    listener: (event: HaloMacNotificationEventPayload) => void,
  ) => () => void;
}

type HaloMacNotificationEventPayload =
  | {
      readonly type: "click";
      readonly tag: string;
      readonly environmentId: string;
      readonly threadId: string;
    }
  | {
      readonly type: "approval";
      readonly tag: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly requestId: string;
      readonly decision: "accept" | "decline";
    };

function isDarwinNotificationClient(): boolean {
  if (typeof window === "undefined") return false;
  const desktopPlatform = window.desktopBridge?.getClientPlatform?.();
  if (typeof desktopPlatform === "string") return desktopPlatform === "darwin";
  return isMacPlatform(navigator.platform);
}

function readHaloMacNotificationBridge(): HaloMacNotificationBridge | undefined {
  if (!isDarwinNotificationClient()) return undefined;
  return (window as { haloDesktopBridge?: HaloMacNotificationBridge }).haloDesktopBridge;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<string, PendingNotificationEntry>();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const inFlightApprovalResponses = new Set<string>();
  let disposed = false;
  let modeEpoch = 0;
  const windowsDesktop = window.desktopBridge?.getClientPlatform() === "win32";
  const nativeNotifications = windowsDesktop
    ? window.desktopBridge?.threadNotifications
    : undefined;
  let notificationSequence = 0;
  let excludedEnvironmentIds: ReadonlySet<EnvironmentId> = new Set();
  let scopedProjectKeys: ReadonlySet<string> | null = null;
  const inSidebarScope = (
    environmentId: EnvironmentId,
    thread: Pick<EnvironmentThreadShell, "projectId">,
  ) =>
    !excludedEnvironmentIds.has(environmentId) &&
    (scopedProjectKeys === null || scopedProjectKeys.has(`${environmentId}:${thread.projectId}`));

  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  /** The thread in the open tab of the route thread's panel. */
  const activePanelThreadId = (byThreadKey = useRightPanelStore.getState().byThreadKey) => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return null;
    const activeRef = { environmentId, threadId };
    if (isThreadPoppedOut(activeRef)) return null;
    const surface = selectActiveRightPanelSurface(byThreadKey, activeRef);
    return surface?.kind === "thread" ? surface.threadId : null;
  };
  /** Whether the main window shows the thread: on its own route, or a side chat as the open panel tab. */
  const isOnScreen = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const active = activeThread();
    if (active.environmentId !== environmentId || active.threadId === undefined) return false;
    if (active.threadId === thread.id) return true;
    return thread.lineage.sideChat === true && activePanelThreadId() === thread.id;
  };
  const visitedAtMs = (thread: EnvironmentThreadShell) =>
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : Number.NEGATIVE_INFINITY;
  const isThreadArchivedOrDeleted = (state: NotificationState) =>
    state.thread.archivedAt !== null || state.thread.deletedAt !== null;
  const matchesNotificationIdentity = (
    current: NotificationState,
    expected: NotificationState,
    kind: ThreadNotificationKind,
  ): boolean => {
    // A run that ended on blocked tool calls asks for input with no request to match.
    if (kind === "completion" || expected.attention === null) {
      return (
        current.settled &&
        current.completedAt === expected.completedAt &&
        current.thread.latestRun?.runId === expected.thread.latestRun?.runId
      );
    }
    return (
      current.attention !== null &&
      current.attention === expected.attention &&
      current.requestId === expected.requestId
    );
  };
  const isNotificationEligible = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
  ): boolean => {
    if (isThreadArchivedOrDeleted(state)) return false;
    if (isMutedAutomationRun(registry, environmentId, state.raw)) return false;
    if (!inSidebarScope(environmentId, state.thread)) return false;
    if (
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: state.thread.id }))
    ) {
      return false;
    }
    if (kind === "completion") {
      if (state.raw.latestRunStopRequested === true || state.raw.latestRunQuiet === true) {
        return false;
      }
      if (isSnoozedForNotification(state.thread, state.completedAt, Date.now())) {
        return false;
      }
    }
    return true;
  };
  const trackNotification = (
    {
      tag,
      environmentId,
      threadId,
      visitedAtMs,
    }: Pick<DesktopThreadNotification, "tag" | "environmentId" | "threadId" | "visitedAtMs">,
    close: () => void,
    { isApproval, requestId, nativeId }: NotificationRequest & { readonly nativeId?: string },
    restoring = false,
  ): PendingNotificationEntry => {
    pending.get(tag)?.close();
    const entry: PendingNotificationEntry = {
      environmentId,
      threadId,
      close,
      visitedAtMs: visitedAtMs ?? Number.NEGATIVE_INFINITY,
      isApproval,
      requestId,
      nativeId,
    };
    pending.set(tag, entry);
    if (!restoring) setNotificationBadge(pending.size);
    return entry;
  };
  const removePendingEntry = (
    tag: string,
    entry: PendingNotificationEntry,
    options?: { readonly close?: boolean },
  ): boolean => {
    if (pending.get(tag) !== entry) return false;
    if (options?.close !== false) entry.close();
    pending.delete(tag);
    setNotificationBadge(pending.size);
    return true;
  };
  const closePendingTag = (tag: string) => {
    const entry = pending.get(tag);
    if (entry === undefined) return;
    removePendingEntry(tag, entry);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<string, Array<ToastId>>();
  const forgetToast = (key: string, toastId: ToastId) => {
    const remaining = (openToasts.get(key) ?? []).filter((id) => id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, remaining);
  };
  const closeToasts = (shouldClose: (key: string) => boolean) => {
    for (const [key, toastIds] of openToasts) {
      if (!shouldClose(key)) continue;
      for (const toastId of toastIds) toastManager.close(toastId);
      openToasts.delete(key);
    }
  };
  const closeThreadPendingAndToasts = (environmentId: EnvironmentId, threadId: ThreadId) => {
    closeToasts((key) => key === threadKey({ environmentId, threadId }));
    closePendingTag(threadNotificationTag(environmentId, threadId));
  };
  // Visits are only recorded while a window is focused, so a later visit means another client read it.
  // Pending approvals stay badged across visits and clear once their approval request resolves,
  // or when the thread is archived or deleted.
  const closeVisitedOrResolvedPending = (
    environmentId: EnvironmentId,
    state: NotificationState,
  ) => {
    if (isThreadArchivedOrDeleted(state)) {
      closeThreadPendingAndToasts(environmentId, state.thread.id);
      return;
    }
    const tag = threadNotificationTag(environmentId, state.thread.id);
    const entry = pending.get(tag);
    if (entry === undefined) return;
    const visited = !entry.isApproval && visitedAtMs(state.thread) > entry.visitedAtMs;
    const approvalResolved =
      entry.isApproval &&
      (state.status !== "approval" ||
        (entry.requestId !== null && state.requestId !== entry.requestId));
    if (!visited && !approvalResolved) return;
    removePendingEntry(tag, entry);
  };
  const isThreadFocused = (
    environmentId: EnvironmentId,
    thread: EnvironmentThreadShell,
  ): boolean => {
    const ref = { environmentId, threadId: thread.id };
    if (isThreadPopoutFocused(ref)) return true;
    if (document.visibilityState !== "visible" || !document.hasFocus()) return false;
    return isOnScreen(environmentId, thread) && !isThreadPoppedOut(ref);
  };
  // Focusing the window or opening a thread clears only the non-approval notifications of the
  // threads on screen, preserving unread badges for unvisited threads and active pending approvals.
  const clearCompletionPending = (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    const tag = threadNotificationTag(environmentId, threadId);
    const entry = pending.get(tag);
    if (entry === undefined || entry.isApproval) return;
    removePendingEntry(tag, entry);
  };
  const clearActiveThreadCompletionPending = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    clearCompletionPending(environmentId, threadId);
    const panelThreadId = activePanelThreadId();
    if (panelThreadId !== null) clearCompletionPending(environmentId, panelThreadId);
  };
  const closeThreadNotifications = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened);
    clearCompletionPending(environmentId, threadId);
  };
  const closePanelThreadNotifications = () => {
    const { environmentId } = activeThread();
    const threadId = activePanelThreadId();
    if (environmentId === undefined || threadId === null) return;
    closeThreadNotifications(environmentId, threadId);
  };
  const closeOpenedThreadNotifications = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    closeThreadNotifications(environmentId, threadId);
    closePanelThreadNotifications();
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left a live environment's list cannot be judged, so it closes too;
  // temporarily unavailable environments retain their pending entries until live again.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string) => {
      if (hidden.has(key)) return true;
      const ref = parseThreadKey(key);
      if (excludedEnvironmentIds.has(ref.environmentId)) return true;
      const envEntry = watched.get(ref.environmentId);
      // Restored Windows notifications can precede both discovery and the first live snapshot.
      if (nativeNotifications && (!envEntry || envEntry.reconnecting)) return false;
      const thread =
        envEntry?.previous.get(ref.threadId)?.thread ??
        envEntry?.restingSideChats.get(ref.threadId);
      return (
        (live !== null && envEntry?.live === true && !live.has(key)) ||
        (scopedProjectKeys !== null &&
          thread !== undefined &&
          !inSidebarScope(ref.environmentId, thread))
      );
    };
    closeToasts(shouldClose);
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (!shouldClose(threadKey(entry))) continue;
      entry.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };
  const clearPending = () => {
    for (const { close } of pending.values()) close();
    pending.clear();
    setNotificationBadge(0);
  };
  /** Resolves once the thread is on screen. */
  const openNotification = async (
    {
      environmentId,
      threadId,
      sideChatParentId,
    }: Pick<DesktopThreadNotificationTarget, "environmentId" | "threadId"> &
      Partial<Pick<DesktopThreadNotificationTarget, "sideChatParentId">>,
    focusBrowser = true,
  ) => {
    const threadRef = { environmentId, threadId };
    if (revealThreadPopout(threadRef)) return;
    if (focusBrowser) window.focus();
    void window.desktopBridge?.revealWindow().catch(() => undefined);
    const entry = watched.get(environmentId);
    // A notification can launch the app before this environment connects.
    const thread =
      entry?.previous.get(threadId)?.thread ??
      entry?.restingSideChats.get(threadId) ??
      (sideChatParentId ? { lineage: { sideChat: true, parentThreadId: sideChatParentId } } : null);
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: resolveThreadOpenRoute(threadRef, thread, false),
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  const presentBrowserNotification = (
    input: Omit<DesktopThreadNotification, "id">,
    request: NotificationRequest,
  ) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const { tag } = input;
    try {
      const notification = new Notification(input.title, {
        body: input.body,
        // Closing the previous banner must not withdraw its replacement with the same native ID.
        tag:
          isWindowsPlatform(navigator.platform) || isDarwinNotificationClient()
            ? `${tag}-${(notificationSequence += 1)}`
            : tag,
        silent: true,
        // Electron on Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: input.completion && windowsDesktop,
      });
      const tracked = trackNotification(input, () => notification.close(), request);
      notification.addEventListener("click", () => {
        notification.close();
        if (!request.isApproval) removePendingEntry(tag, tracked, { close: false });
        void openNotification(input);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };
  const fallback = (input: DesktopThreadNotification) => {
    const current = pending.get(input.tag);
    if (current?.nativeId !== input.id) return;
    const { isApproval, requestId } = current;
    presentBrowserNotification(input, { isApproval, requestId });
    removePendingEntry(input.tag, current, { close: false });
  };
  const closeNative = (nativeId: string) => () => {
    void nativeNotifications?.close(nativeId).catch(() => undefined);
  };
  const stopNativeEvents = nativeNotifications?.onEvent((event) => {
    if (event.type === "failed") return fallback(event.notification);
    if (event.type === "restore") {
      const hydrated = isClientSettingsHydrated();
      const disabled = hydrated && !hasDesktopNotifications(getClientSettings().notificationMode);
      for (const input of event.notifications) {
        if (pending.has(input.tag)) continue;
        const close = closeNative(input.id);
        if (disabled) {
          close();
          continue;
        }
        trackNotification(
          input,
          close,
          { isApproval: false, requestId: null, nativeId: input.id },
          true,
        );
      }
      if (!hydrated) return;
      pruneRemovedEnvironments();
      for (const [id, entry] of watched) {
        if (!entry.reconnecting) reconcileNativeNotifications(id, entry);
      }
      closeHiddenPending();
      setNotificationBadge(pending.size);
      return;
    }
    const { id, environmentId, threadId } = event.target;
    const tag = threadNotificationTag(environmentId, threadId);
    const entry = pending.get(tag);
    if (entry?.nativeId === id && !entry.isApproval) {
      removePendingEntry(tag, entry, { close: false });
    }
    // Until it is closed, the desktop app opens the thread again if this renderer crashes.
    void openNotification(event.target, false).then(closeNative(id));
  });

  const present = (
    environmentId: EnvironmentId,
    envEntry: WatchedEnvironment,
    state: NotificationState,
    kind: ThreadNotificationKind,
    m: MessageResolver,
    capturedModeEpoch: number,
    reply?: string | null,
  ) => {
    if (disposed || watched.get(environmentId) !== envEntry || modeEpoch !== capturedModeEpoch) {
      return;
    }
    const { thread, status } = state;
    if (!isNotificationEligible(environmentId, state, kind)) return;
    const { notificationMode, inAppNotificationsEnabled, notificationsOnlyWhenNeeded } =
      getClientSettings();
    // Only when needed quiets sounds and system notifications for finished turns; toasts are their own setting.
    const mode =
      kind === "completion" &&
      !resolveThreadAlertKinds(notificationsOnlyWhenNeeded).notifyOnCompletion
        ? "off"
        : notificationMode;
    const statusTitle =
      kind === "completion"
        ? m(msg("Thread completed"))
        : status === "approval"
          ? m(msg("Approval needed"))
          : status === "limited"
            ? m(msg("Usage limit reached"))
            : status === "failed"
              ? m(msg("Thread failed"))
              : status === "request"
                ? m(msg("Guest request"))
                : m(msg("Input needed"));
    const { title, body } = haloThreadNotificationText({
      kind,
      status,
      statusTitle,
      thread,
      reply,
      m,
      projectTitle: registry
        .get(environmentProjects.projectsAtom)
        .find(
          (project) => project.environmentId === environmentId && project.id === thread.projectId,
        )?.title,
    });
    if (hasNotificationSound(mode)) {
      void playNotificationSound(
        kind,
        () =>
          hasNotificationSound(getClientSettings().notificationMode) &&
          !isMutedAutomationRun(registry, environmentId, state.raw),
      );
    }
    const threadRef = { environmentId, threadId: thread.id };
    // A thread watched in its own focused window needs no toast or OS notification.
    if (isThreadPopoutFocused(threadRef)) return;
    const openThread = () =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: resolveThreadOpenRoute(threadRef, thread, false),
      });
    if (
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      // The main window has only a placeholder for a popped-out thread.
      (!isOnScreen(environmentId, thread) || isThreadPoppedOut(threadRef))
    ) {
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        description: body || undefined,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            if (revealThreadPopout(threadRef)) return;
            openThread();
          },
        },
      });
      openToasts.set(toastKey, [...(openToasts.get(toastKey) ?? []), toastId]);
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus())
    )
      return;
    const tag = threadNotificationTag(environmentId, thread.id);
    const isApproval = status === "approval";
    const request = { isApproval, requestId: state.requestId };
    const capturedVisitedAt = visitedAtMs(thread);
    const input = {
      tag,
      environmentId,
      threadId: thread.id,
      sideChatParentId: thread.lineage.sideChat ? thread.lineage.parentThreadId : null,
      title,
      body,
      visitedAtMs: thread.lastVisitedAt ? capturedVisitedAt : null,
      completion: kind === "completion",
    };
    const canShowDesktopFallback = (): boolean => {
      if (disposed || watched.get(environmentId) !== envEntry) return false;
      if (modeEpoch !== capturedModeEpoch) return false;
      if (!hasDesktopNotifications(getClientSettings().notificationMode)) return false;
      if (document.visibilityState === "visible" && document.hasFocus()) return false;
      if (isThreadPopoutFocused(threadRef)) return false;
      const current = envEntry.previous.get(thread.id);
      if (!current) return false;
      if (!matchesNotificationIdentity(current, state, kind)) return false;
      if (!isNotificationEligible(environmentId, current, kind)) return false;
      if (!isApproval && visitedAtMs(current.thread) > capturedVisitedAt) return false;
      return true;
    };

    const haloBridge = readHaloMacNotificationBridge();
    if (typeof haloBridge?.showMacNotification === "function") {
      const tracked = trackNotification(
        input,
        () => {
          void haloBridge.closeMacNotification?.(tag).catch(() => undefined);
        },
        request,
      );
      const handleFallback = () => {
        if (pending.get(tag) !== tracked) return;
        removePendingEntry(tag, tracked, { close: false });
        if (!canShowDesktopFallback()) return;
        presentBrowserNotification(input, request);
      };
      void haloBridge
        .showMacNotification({
          tag,
          title,
          body,
          environmentId,
          threadId: thread.id,
          approvalRequestId: isApproval ? state.requestId : null,
          approveLabel: m(msg("Approve")),
          denyLabel: m(msg("Deny")),
        })
        .then((shown) => {
          if (shown) {
            if ((disposed || pending.get(tag) !== tracked) && !pending.has(tag)) {
              void haloBridge.closeMacNotification?.(tag).catch(() => undefined);
            }
            return;
          }
          handleFallback();
        })
        .catch(() => {
          handleFallback();
        });
      return;
    }

    if (!nativeNotifications) return presentBrowserNotification(input, request);
    const native = { ...input, id: randomUUID(), body: input.body.slice(0, 1024) };
    trackNotification(native, closeNative(native.id), { ...request, nativeId: native.id });
    void nativeNotifications
      .show(native)
      .then((accepted) => {
        if (!accepted) fallback(native);
      })
      .catch(() => fallback(native));
  };

  function reconcileNativeNotifications(environmentId: EnvironmentId, entry: WatchedEnvironment) {
    for (const [tag, item] of pending) {
      if (!item.nativeId || item.environmentId !== environmentId) continue;
      const raw =
        entry.previous.get(item.threadId)?.raw ?? entry.restingSideChats.get(item.threadId);
      if (
        raw &&
        !raw.archivedAt &&
        inSidebarScope(environmentId, raw) &&
        (item.isApproval || (raw.lastVisitedAt?.epochMilliseconds ?? -Infinity) <= item.visitedAtMs)
      )
        continue;
      removePendingEntry(tag, item);
    }
  }

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[ThreadNotificationObservation | undefined, NotificationState]> = [];
    let restingCount = 0;
    for (const rawThread of threads) {
      const sideChat = rawThread.lineage.sideChat === true;
      const underParent =
        !sideChat &&
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        );
      // A captain on another machine does not hear of turns it did not start, such as a schedule's.
      if (underParent && rawThread.delegatedFrom?.claimId === undefined) continue;
      const prior = previous.get(rawThread.id);
      let newResult = false;
      if (sideChat && prior === undefined) {
        const resting = entry.restingSideChats.get(rawThread.id);
        newResult = resting !== undefined && hasNewerResult(resting, rawThread);
        if (!newResult && isAtRest(rawThread)) {
          entry.restingSideChats.set(rawThread.id, rawThread);
          restingCount += 1;
          continue;
        }
        entry.restingSideChats.delete(rawThread.id);
      }
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.underParent === underParent &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      // A waiting guest must not hide a side chat's result, or answering them announces it again.
      let status = resolveThreadListStatus(
        sideChat ? { ...thread, pendingGuestMessageCount: 0 } : thread,
      );
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      // Requests of a side chat, and of a captain's thread, notify through its parent.
      const needsAttention =
        status === "failed" ||
        status === "limited" ||
        (!sideChat &&
          !underParent &&
          (status === "input" ||
            status === "action" ||
            status === "request" ||
            status === "approval"));
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled =
        completed && (hasUnseenPermissionDenial(thread) || !monitorHoldsWakeCompletion(rawThread));
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        underParent,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([newResult ? NOTHING_ANNOUNCED : prior, state]);
      closeVisitedOrResolvedPending(environmentId, state);
    }
    if (entry.restingSideChats.size > restingCount) {
      const listed = new Set(threads.map((thread) => thread.id));
      for (const threadId of entry.restingSideChats.keys()) {
        if (!listed.has(threadId)) entry.restingSideChats.delete(threadId);
      }
    }
    entry.reconnecting = false;
    entry.previous = next;
    if (nativeNotifications) reconcileNativeNotifications(environmentId, entry);
    entry.gate.retain(new Set(next.keys()));
    // Clear pending notifications and toasts for threads removed from a live snapshot
    // (deleted or archived off the active list). Temporarily unavailable environments skip
    // observeThreads while non-live, preserving their pending entries until live again.
    // Side chats at rest are listed too, but tracked apart from `next`.
    const isListed = (threadId: ThreadId) =>
      next.has(threadId) || entry.restingSideChats.has(threadId);
    closeToasts((key) => {
      const ref = parseThreadKey(key);
      return ref.environmentId === environmentId && !isListed(ref.threadId);
    });
    const pendingCountBeforePrune = pending.size;
    for (const [tag, pendingEntry] of pending) {
      if (pendingEntry.environmentId !== environmentId || isListed(pendingEntry.threadId)) {
        continue;
      }
      pendingEntry.close();
      pending.delete(tag);
    }
    if (pendingCountBeforePrune !== pending.size) setNotificationBadge(pending.size);
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: isThreadArchivedOrDeleted(state),
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          isMutedAutomationRun(registry, environmentId, state.raw) ||
          !inSidebarScope(environmentId, state.thread),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      restingSideChats: new Map(),
      reconnecting: false,
      live: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, gateKind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        // A run that ended on blocked tool calls alerts like a finished one, but asks for the user.
        const kind = hasUnseenPermissionDenial(state.thread) ? "input" : gateKind;
        if (!isNotificationEligible(environmentId, state, kind)) return;
        const capturedModeEpoch = modeEpoch;
        const capturedVisitedAt = visitedAtMs(state.thread);
        const threadRef = { environmentId, threadId };
        const canContinue = (checkIdentity: boolean): NotificationState | null => {
          if (disposed || watched.get(environmentId) !== entry) return null;
          if (modeEpoch !== capturedModeEpoch) return null;
          const settings = getClientSettings();
          if (settings.notificationMode === "off" && !settings.inAppNotificationsEnabled) {
            return null;
          }
          const current = entry.previous.get(threadId);
          if (!current) return null;
          if (checkIdentity && !matchesNotificationIdentity(current, state, kind)) return null;
          if (!isNotificationEligible(environmentId, current, kind)) return null;
          if (visitedAtMs(current.thread) > capturedVisitedAt) return null;
          return current;
        };
        const shouldExtractReply = (current: NotificationState): boolean => {
          const settings = getClientSettings();
          const canShowToast =
            settings.inAppNotificationsEnabled &&
            document.visibilityState === "visible" &&
            document.hasFocus() &&
            !isThreadFocused(environmentId, current.thread);
          const canShowDesktop =
            hasDesktopNotifications(settings.notificationMode) &&
            !(document.visibilityState === "visible" && document.hasFocus()) &&
            !isThreadPopoutFocused(threadRef);
          return (canShowToast || canShowDesktop) && !isThreadArchivedOrDeleted(current);
        };
        void getMessages().then((m) => {
          const currentAfterMessages = canContinue(state.attention === null);
          if (!currentAfterMessages) return;
          if (kind !== "completion") {
            present(environmentId, entry, state, kind, m, capturedModeEpoch);
            return;
          }
          if (!shouldExtractReply(currentAfterMessages)) {
            present(environmentId, entry, currentAfterMessages, kind, m, capturedModeEpoch);
            return;
          }
          const startedFocused = isThreadFocused(environmentId, currentAfterMessages.thread);
          haloWithLatestReply(registry, environmentId, threadId, (reply) => {
            const currentAfterReply = canContinue(true);
            if (!currentAfterReply) return;
            if (!startedFocused && isThreadFocused(environmentId, currentAfterReply.thread)) return;
            present(environmentId, entry, currentAfterReply, kind, m, capturedModeEpoch, reply);
          });
        });
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        const nextThreads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (nextThreads !== null) {
          // Cursor and project events keep the thread snapshot. Requests and delegated
          // visibility are subscribed separately, so changes there still get observed.
          if (threads === nextThreads) return;
          threads = nextThreads;
          entry.live = true;
          observeThreads(environmentId, entry, threads);
          return;
        }
        // Clear the comparison on disconnect so a reconnect observes even the same rows.
        threads = null;
        entry.live = false;
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    if (!enabled) closeToasts(() => true);
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    const isRemoved = (environmentId: EnvironmentId) =>
      !activeIds.has(environmentId) &&
      (!nativeNotifications ||
        watched.has(environmentId) ||
        registry.get(environmentUnreachableAtom(environmentId)));
    closeToasts((key) => isRemoved(parseThreadKey(key).environmentId));
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (!isRemoved(entry.environmentId)) continue;
      entry.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: ClientSettings["notificationMode"] | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const nextMode = getClientSettings().notificationMode;
    if (nextMode === appliedMode) return;
    modeEpoch += 1;
    stopModeListeners();
    if (appliedMode !== null || !hasDesktopNotifications(nextMode)) clearPending();
    else setNotificationBadge(pending.size);
    appliedMode = nextMode;
    const stops: Array<() => void> = [];
    if (hasDesktopNotifications(nextMode)) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear(clearPending);
      const unsubscribeMacEvents = readHaloMacNotificationBridge()?.onMacNotificationEvent?.(
        (event) => {
          if (disposed) return;
          if (event.type === "click") {
            const existing = pending.get(event.tag);
            if (existing && !existing.isApproval) removePendingEntry(event.tag, existing);
            void openNotification({
              environmentId: EnvironmentId.make(event.environmentId),
              threadId: ThreadId.make(event.threadId),
            });
            return;
          }
          if (event.type === "approval") {
            const environmentId = EnvironmentId.make(event.environmentId);
            const threadId = ThreadId.make(event.threadId);
            const requestId = RuntimeRequestId.make(event.requestId);
            const responseKey = JSON.stringify([environmentId, threadId, requestId]);
            const entry = pending.get(event.tag);
            if (
              !entry?.isApproval ||
              entry.environmentId !== environmentId ||
              entry.threadId !== threadId ||
              entry.requestId !== requestId ||
              inFlightApprovalResponses.has(responseKey)
            ) {
              return;
            }
            inFlightApprovalResponses.add(responseKey);
            const ref = { environmentId, threadId };
            void runAtomCommand(
              registry,
              threadEnvironment.respondToApproval,
              {
                environmentId,
                input: {
                  threadId,
                  requestId,
                  decision: event.decision,
                },
              },
              { label: "mac notification approval response", reportFailure: false },
            ).then(
              (result) => {
                inFlightApprovalResponses.delete(responseKey);
                if (result._tag === "Success") {
                  if (disposed) return;
                  const currentPending = pending.get(event.tag);
                  if (
                    currentPending !== undefined &&
                    currentPending.isApproval &&
                    currentPending.environmentId === environmentId &&
                    currentPending.threadId === threadId &&
                    currentPending.requestId === event.requestId
                  ) {
                    removePendingEntry(event.tag, currentPending);
                  }
                  return;
                }
                if (disposed || isAtomCommandInterrupted(result)) return;
                // Keep the pending approval badge intact and reveal the thread for recovery.
                void openNotification(ref);
                const failure = squashAtomCommandFailure(result);
                void getMessages().then((m) => {
                  if (disposed) return;
                  toastManager.add({
                    type: "error",
                    title: m(msg("Failed to submit approval decision.")),
                    description: errorDisplayMessage(failure, m) ?? undefined,
                  });
                });
              },
              (error) => {
                inFlightApprovalResponses.delete(responseKey);
                if (disposed) return;
                void openNotification(ref);
                void getMessages().then((m) => {
                  if (disposed) return;
                  toastManager.add({
                    type: "error",
                    title: m(msg("Failed to submit approval decision.")),
                    description: errorDisplayMessage(error, m) ?? undefined,
                  });
                });
              },
            );
          }
        },
      );
      window.addEventListener("focus", clearActiveThreadCompletionPending);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        unsubscribeMacEvents?.();
        window.removeEventListener("focus", clearActiveThreadCompletionPending);
        clearPending();
      });
    }
    if (hasNotificationSound(nextMode)) {
      // Electron's default autoplay policy needs no gesture, unlike browsers.
      if (window.desktopBridge) unlockNotificationAudio();
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const syncSidebarScope = () => {
    const { sidebarExcludedEnvironmentIds, sidebarProjectScopeKeys } = useUiStateStore.getState();
    excludedEnvironmentIds = new Set(sidebarExcludedEnvironmentIds);
    const settings = selectProjectGroupingSettings(getClientSettings());
    const groups = buildSidebarProjectSnapshots(
      {
        projects: registry.get(environmentProjects.projectsAtom),
        settings,
        excludedEnvironmentIds,
        groupScratchProjects: true,
        primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
        resolveEnvironmentLabel: () => null,
      },
      mSource,
    );
    const scope = resolveSidebarProjectScope({
      groups,
      keys: sidebarProjectScopeKeys,
      settings,
    });
    scopedProjectKeys = scope.scopedProjectKeys;
    closeHiddenPending();
  };
  const unsubscribeSidebarScope = useUiStateStore.subscribe((state, previous) => {
    if (
      state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys ||
      state.sidebarExcludedEnvironmentIds !== previous.sidebarExcludedEnvironmentIds
    ) {
      syncSidebarScope();
    }
  });
  const unsubscribeProjects = [
    registry.subscribe(environmentProjects.projectsAtom, syncSidebarScope),
    registry.subscribe(primaryEnvironmentIdAtom, syncSidebarScope),
  ];
  const onSettings = () => {
    // A failed read leaves the default mode off. Only saved settings can withdraw retained toasts.
    if (nativeNotifications && !isClientSettingsHydrated()) return;
    syncSidebarScope();
    applyMode();
    if (nativeNotifications && pending.size > 0) pruneRemovedEnvironments();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeHydration = nativeNotifications && subscribeClientSettingsHydration(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadNotifications);
  const unsubscribePanel = useRightPanelStore.subscribe((state, previous) => {
    if (state.byThreadKey === previous.byThreadKey) return;
    if (activePanelThreadId() !== activePanelThreadId(previous.byThreadKey)) {
      closePanelThreadNotifications();
    }
  });
  onSettings();

  void nativeNotifications?.setReady(true).catch(() => undefined);
  return () => {
    disposed = true;
    inFlightApprovalResponses.clear();
    unsubscribeHydration?.();
    stopNativeEvents?.();
    void nativeNotifications?.setReady(false).catch(() => undefined);
    unsubscribeSettings();
    unsubscribeSidebarScope();
    for (const unsubscribe of unsubscribeProjects) unsubscribe();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    unsubscribePanel();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    stopModeListeners();
    closeToasts(() => true);
  };
}
