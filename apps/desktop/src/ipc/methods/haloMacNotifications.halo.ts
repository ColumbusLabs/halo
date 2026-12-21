import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const HALO_MAC_NOTIFICATION_SHOW_CHANNEL = "desktop:halo-mac-notification-show";
const HALO_MAC_NOTIFICATION_CLOSE_CHANNEL = "desktop:halo-mac-notification-close";
const HALO_MAC_NOTIFICATION_EVENT_CHANNEL = "desktop:halo-mac-notification-event";
export const HALO_WINDOW_FOCUS_CHANGE_CHANNEL = "desktop:halo-window-focus-change";

const ShowMacNotificationPayload = Schema.Struct({
  tag: Schema.String,
  title: Schema.String,
  body: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  approvalRequestId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  approveLabel: Schema.optionalKey(Schema.String),
  denyLabel: Schema.optionalKey(Schema.String),
});

export type HaloMacNotificationEvent =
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

interface ActiveMacNotification {
  readonly notification: Electron.Notification;
  dismissedByApp: boolean;
  handled: boolean;
}

/**
 * Installs main-process macOS Notification support with `Approve` / `Deny` action buttons.
 * Notifications are tracked per-tag (per thread) so focusing the window never wipes unvisited
 * threads' notifications or active pending approvals.
 */
export const installHaloMacNotifications = Effect.fn("desktop.ipc.installHaloMacNotifications")(
  function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin") return;

    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const electronWindow = yield* Effect.serviceOption(ElectronWindow.ElectronWindow);
    const services = yield* Effect.context<never>();
    const runSyncWith = Effect.runSyncWith(services);
    const runPromiseWith = Effect.runPromiseWith(services);
    const active = new Map<string, ActiveMacNotification>();

    const getMainWindow = (): Electron.BrowserWindow | undefined => {
      if (Option.isSome(electronWindow)) {
        const main = runSyncWith(electronWindow.value.main);
        if (Option.isSome(main) && !main.value.isDestroyed()) return main.value;
      }
      return Electron.BrowserWindow?.getAllWindows?.().find((window) => !window.isDestroyed());
    };

    const sendEvent = (event: HaloMacNotificationEvent) => {
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(HALO_MAC_NOTIFICATION_EVENT_CHANNEL, event);
      }
    };

    const dismissEntry = (entry: ActiveMacNotification) => {
      entry.dismissedByApp = true;
      try {
        entry.notification.close();
      } catch {
        // Ignore teardown errors from already-dismissed OS notifications.
      }
    };

    const closeAll = () => {
      for (const entry of active.values()) {
        dismissEntry(entry);
      }
      active.clear();
    };

    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: HALO_MAC_NOTIFICATION_SHOW_CHANNEL,
        payload: ShowMacNotificationPayload,
        result: Schema.Boolean,
        handler: (input) =>
          Effect.sync(() => {
            if (platform !== "darwin") return false;
            if (
              typeof Electron.Notification !== "function" ||
              !Electron.Notification.isSupported()
            ) {
              return false;
            }
            const previous = active.get(input.tag);
            if (previous) {
              active.delete(input.tag);
              dismissEntry(previous);
            }
            const approvalRequestId = input.approvalRequestId ?? null;
            const actions: Electron.NotificationAction[] | undefined =
              approvalRequestId !== null
                ? [
                    { type: "button", text: input.approveLabel || "Approve" },
                    { type: "button", text: input.denyLabel || "Deny" },
                  ]
                : undefined;

            let entry: ActiveMacNotification | undefined;
            try {
              const notification = new Electron.Notification({
                title: input.title,
                body: input.body,
                silent: true,
                ...(actions ? { actions } : {}),
              });
              entry = { notification, dismissedByApp: false, handled: false };
              const currentEntry = entry;
              active.set(input.tag, currentEntry);

              notification.on("click", () => {
                if (currentEntry.dismissedByApp || currentEntry.handled) return;
                currentEntry.handled = true;
                if (active.get(input.tag) === currentEntry) active.delete(input.tag);
                const mainWindow = getMainWindow();
                if (mainWindow && !mainWindow.isDestroyed()) {
                  if (Option.isSome(electronWindow)) {
                    void runPromiseWith(electronWindow.value.reveal(mainWindow)).catch(() => {});
                  } else {
                    mainWindow.show();
                    mainWindow.focus();
                  }
                }
                sendEvent({
                  type: "click",
                  tag: input.tag,
                  environmentId: input.environmentId,
                  threadId: input.threadId,
                });
              });

              notification.on("action", (_event, index) => {
                if (currentEntry.dismissedByApp || currentEntry.handled) return;
                if (approvalRequestId === null) return;
                const decision = index === 0 ? "accept" : index === 1 ? "decline" : null;
                if (decision === null) return;
                currentEntry.handled = true;
                if (active.get(input.tag) === currentEntry) active.delete(input.tag);
                sendEvent({
                  type: "approval",
                  tag: input.tag,
                  environmentId: input.environmentId,
                  threadId: input.threadId,
                  requestId: approvalRequestId,
                  decision,
                });
              });

              notification.on("close", () => {
                if (active.get(input.tag) === currentEntry) active.delete(input.tag);
              });

              notification.show();
              return true;
            } catch {
              if (entry && active.get(input.tag) === entry) {
                active.delete(input.tag);
              }
              return false;
            }
          }),
      }),
    );

    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: HALO_MAC_NOTIFICATION_CLOSE_CHANNEL,
        payload: Schema.String,
        result: Schema.Void,
        handler: (tag) =>
          Effect.sync(() => {
            const existing = active.get(tag);
            if (!existing) return;
            active.delete(tag);
            dismissEntry(existing);
          }),
      }),
    );

    yield* app.on("before-quit", closeAll);
    yield* Effect.addFinalizer(() => Effect.sync(closeAll));
  },
);
