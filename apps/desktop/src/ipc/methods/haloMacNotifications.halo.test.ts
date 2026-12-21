import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

const native = vi.hoisted(() => {
  class MockNotification {
    static supported = true;
    static throwOnShow = false;
    static instances: MockNotification[] = [];
    static isSupported = () => MockNotification.supported;
    readonly options: Record<string, unknown>;
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    show = vi.fn(() => {
      if (MockNotification.throwOnShow) throw new Error("Notification failed");
    });
    close = vi.fn();

    constructor(options: Record<string, unknown>) {
      this.options = options;
      MockNotification.instances.push(this);
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      const existing = this.listeners.get(event) ?? [];
      existing.push(listener);
      this.listeners.set(event, existing);
      return this;
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) {
        listener(...args);
      }
    }
  }

  return {
    MockNotification,
    appListeners: new Map<string, () => void>(),
    window: {
      isDestroyed: vi.fn(() => false),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() },
    },
    exposedBridges: new Map<string, Record<string, unknown>>(),
    ipcRenderer: {
      invoke: vi.fn(),
      sendSync: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
      off: vi.fn(),
    },
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Unit test runs in Node without an Electron runtime.
vi.mock("electron", () => ({
  app: {
    on: (event: string, listener: () => void) => native.appListeners.set(event, listener),
    removeListener: (event: string) => native.appListeners.delete(event),
  },
  BrowserWindow: {
    getAllWindows: () => [native.window],
  },
  Notification: native.MockNotification,
  contextBridge: {
    exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
      native.exposedBridges.set(name, api);
    },
  },
  ipcRenderer: native.ipcRenderer,
  webFrame: { getZoomFactor: () => 1 },
  webUtils: { getPathForFile: () => "" },
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Preload imports Clerk's bridge helper; stubbed outside Electron.
vi.mock("@clerk/electron/preload", () => ({
  exposeClerkBridge: vi.fn(),
}));

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installHaloMacNotifications } from "./haloMacNotifications.halo.ts";

beforeEach(() => {
  vi.clearAllMocks();
  native.MockNotification.supported = true;
  native.MockNotification.throwOnShow = false;
  native.MockNotification.instances = [];
  native.appListeners.clear();
  native.exposedBridges.clear();
  native.window.isDestroyed.mockReturnValue(false);
});

it.effect(
  "installs Darwin actionable notifications, prevents duplicate actions, and ignores replaced ones",
  () =>
    Effect.gen(function* () {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* installHaloMacNotifications();
          const showHandler = handlers.get("desktop:halo-mac-notification-show")!;
          const closeHandler = handlers.get("desktop:halo-mac-notification-close")!;
          expect(showHandler).toBeDefined();
          expect(closeHandler).toBeDefined();

          const event = { sender: { id: 1 } };
          const shownFirst = yield* Effect.promise(() =>
            Promise.resolve(
              showHandler(event, {
                tag: "tag-1",
                title: "Chat",
                body: "Approval needed",
                environmentId: "env-1",
                threadId: "thread-1",
                approvalRequestId: "req-1",
                approveLabel: "Approve",
                denyLabel: "Deny",
              }),
            ),
          );
          expect(shownFirst).toBe(true);
          const first = native.MockNotification.instances[0]!;
          expect(first.options.actions).toEqual([
            { type: "button", text: "Approve" },
            { type: "button", text: "Deny" },
          ]);

          // Replacing the tag closes the first notification and ignores late events on it.
          const shownSecond = yield* Effect.promise(() =>
            Promise.resolve(
              showHandler(event, {
                tag: "tag-1",
                title: "Chat",
                body: "Approval needed",
                environmentId: "env-1",
                threadId: "thread-1",
                approvalRequestId: "req-2",
              }),
            ),
          );
          expect(shownSecond).toBe(true);
          expect(first.close).toHaveBeenCalledTimes(1);
          first.emit("action", {}, 0);
          first.emit("click");
          expect(native.window.webContents.send).not.toHaveBeenCalled();

          // Duplicate action events on the active notification only send once.
          const second = native.MockNotification.instances[1]!;
          second.emit("action", {}, 0);
          second.emit("action", {}, 1);
          second.emit("click");
          expect(native.window.webContents.send).toHaveBeenCalledTimes(1);
          expect(native.window.webContents.send).toHaveBeenCalledWith(
            "desktop:halo-mac-notification-event",
            {
              type: "approval",
              tag: "tag-1",
              environmentId: "env-1",
              threadId: "thread-1",
              requestId: "req-2",
              decision: "accept",
            },
          );

          // Explicit close dismisses and suppresses late events.
          yield* Effect.promise(() =>
            Promise.resolve(
              showHandler(event, {
                tag: "tag-2",
                title: "Chat 2",
                body: "Done",
                environmentId: "env-1",
                threadId: "thread-2",
              }),
            ),
          );
          const third = native.MockNotification.instances[2]!;
          yield* Effect.promise(() => Promise.resolve(closeHandler(event, "tag-2")));
          expect(third.close).toHaveBeenCalledTimes(1);
          third.emit("click");
          expect(native.window.webContents.send).toHaveBeenCalledTimes(1);

          // Unsupported or throwing Electron.Notification returns false cleanly.
          native.MockNotification.supported = false;
          expect(
            yield* Effect.promise(() =>
              Promise.resolve(
                showHandler(event, {
                  tag: "tag-3",
                  title: "Chat 3",
                  body: "Done",
                  environmentId: "env-1",
                  threadId: "thread-3",
                }),
              ),
            ),
          ).toBe(false);

          native.MockNotification.supported = true;
          native.MockNotification.throwOnShow = true;
          expect(
            yield* Effect.promise(() =>
              Promise.resolve(
                showHandler(event, {
                  tag: "tag-4",
                  title: "Chat 4",
                  body: "Done",
                  environmentId: "env-1",
                  threadId: "thread-4",
                }),
              ),
            ),
          ).toBe(false);
        }),
      ).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide([
          ElectronApp.layer,
          DesktopIpc.layerTest({
            handle: (channel, handler) => {
              handlers.set(channel, handler);
            },
            removeHandler: (channel) => {
              handlers.delete(channel);
            },
            on: vi.fn(),
            removeAllListeners: vi.fn(),
          }),
        ]),
      );
      expect(handlers.size).toBe(0);
      expect(native.appListeners.size).toBe(0);
    }),
);

it.effect("does not install Mac notification handlers on non-Darwin platforms", () =>
  Effect.gen(function* () {
    for (const platform of ["win32", "linux"] as const) {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      yield* Effect.scoped(installHaloMacNotifications()).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provide([
          ElectronApp.layer,
          DesktopIpc.layerTest({
            handle: (channel, handler) => {
              handlers.set(channel, handler);
            },
            removeHandler: (channel) => {
              handlers.delete(channel);
            },
            on: vi.fn(),
            removeAllListeners: vi.fn(),
          }),
        ]),
      );
      expect(handlers.size).toBe(0);
    }
  }),
);

it("exposes Mac notification bridge methods in preload only on Darwin", async () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalConnectConfig = Object.getOwnPropertyDescriptor(
    globalThis,
    "__T3CODE_BUILD_CONNECT_CONFIG__",
  );
  const makeStubTarget = () =>
    Object.assign(new EventTarget(), {
      fullscreenElement: null,
      documentElement: { style: { setProperty: vi.fn() } },
      localStorage: { getItem: () => null, setItem: () => undefined },
    });

  const loadPreloadFor = async (platform: NodeJS.Platform) => {
    vi.resetModules();
    native.exposedBridges.clear();
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    Object.defineProperty(globalThis, "__T3CODE_BUILD_CONNECT_CONFIG__", {
      value: null,
      configurable: true,
    });
    const stubDoc = makeStubTarget();
    const stubWin = Object.assign(makeStubTarget(), { document: stubDoc });
    Object.defineProperty(globalThis, "document", { value: stubDoc, configurable: true });
    Object.defineProperty(globalThis, "window", { value: stubWin, configurable: true });
    await import("../../preload.ts");
    return native.exposedBridges.get("haloDesktopBridge");
  };

  try {
    const darwinBridge = await loadPreloadFor("darwin");
    expect(typeof darwinBridge?.showMacNotification).toBe("function");
    expect(typeof darwinBridge?.closeMacNotification).toBe("function");
    expect(typeof darwinBridge?.onMacNotificationEvent).toBe("function");
    expect(typeof darwinBridge?.setWindowTheme).toBe("function");
    expect(typeof darwinBridge?.onWindowFocusChange).toBe("function");

    for (const platform of ["win32", "linux"] as const) {
      const nonDarwinBridge = await loadPreloadFor(platform);
      expect(nonDarwinBridge?.showMacNotification).toBeUndefined();
      expect(nonDarwinBridge?.closeMacNotification).toBeUndefined();
      expect(nonDarwinBridge?.onMacNotificationEvent).toBeUndefined();
      expect(typeof nonDarwinBridge?.setWindowTheme).toBe("function");
      expect(typeof nonDarwinBridge?.onWindowFocusChange).toBe("function");
    }
  } finally {
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
    if (originalConnectConfig) {
      Object.defineProperty(globalThis, "__T3CODE_BUILD_CONNECT_CONFIG__", originalConnectConfig);
    } else {
      delete (globalThis as { __T3CODE_BUILD_CONNECT_CONFIG__?: unknown })
        .__T3CODE_BUILD_CONNECT_CONFIG__;
    }
    Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true });
  }
});
