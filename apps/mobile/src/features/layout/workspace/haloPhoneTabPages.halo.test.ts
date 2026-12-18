import { describe, expect, it } from "vite-plus/test";

import { haloPhoneTabRoutes, type HaloPhoneTab } from "./haloPhoneTabPages.halo";

type Route = { readonly name: string; readonly key?: string; readonly params?: object };

const home = { key: "home", name: "Home" };
const settings = { key: "settings", name: "Settings" };
const about = { key: "about", name: "SettingsAbout" };
const chat = {
  key: "thread",
  name: "Thread",
  params: { environmentId: "env", threadId: "thread-a" },
};
const lists: Record<HaloPhoneTab, readonly Route[]> = {
  threads: [home],
  pullRequests: [home],
  issues: [home],
  usage: [home],
  workflows: [home],
  settings: [home, settings],
};

function tabs(threadOpens: (thread: { threadId: string }) => boolean = () => true) {
  const remembered = new Map<HaloPhoneTab, readonly Route[]>();
  let current: HaloPhoneTab = "threads";
  let workspace: readonly Route[] = [home];
  return {
    remembered,
    show(routes: readonly Route[]) {
      workspace = routes;
    },
    open(target: HaloPhoneTab) {
      workspace = haloPhoneTabRoutes({
        remembered,
        current,
        target,
        workspace,
        list: lists[target],
        threadOpens,
      });
      current = target;
      return workspace.map((route) => route.name);
    },
  };
}

describe("haloPhoneTabRoutes", () => {
  it("returns to the chat left open in the Chats tab", () => {
    const app = tabs();
    app.show([home, chat]);
    expect(app.open("settings")).toEqual(["Home", "Settings"]);
    expect(app.open("threads")).toEqual(["Home", "Thread"]);
  });

  it("opens the list when the user had backed out of the chat", () => {
    const app = tabs();
    app.show([home, chat]);
    app.show([home]);
    app.open("settings");
    expect(app.open("threads")).toEqual(["Home"]);
  });

  it("opens the list and forgets the page when the tab on screen is tapped", () => {
    const app = tabs();
    app.show([home, chat]);
    app.open("issues");
    app.open("threads");
    expect(app.open("threads")).toEqual(["Home"]);
    expect(app.remembered.has("threads")).toBe(false);
  });

  it("returns to the Settings page left open", () => {
    const app = tabs();
    app.open("settings");
    app.show([home, settings, about]);
    app.open("threads");
    expect(app.open("settings")).toEqual(["Home", "Settings", "SettingsAbout"]);
  });

  it("drops a chat that can no longer be opened, with the pages above it", () => {
    const app = tabs((thread) => thread.threadId !== "thread-a");
    app.show([home, chat, { key: "files", name: "ThreadFiles" }]);
    app.open("settings");
    expect(app.open("threads")).toEqual(["Home"]);
  });

  it("returns to a new-chat draft", () => {
    const app = tabs(() => false);
    app.show([home, { key: "draft", name: "Thread", params: { environmentId: "env" } }]);
    app.open("issues");
    expect(app.open("threads")).toEqual(["Home", "Thread"]);
  });

  it("uses what it remembered once", () => {
    const app = tabs();
    app.show([home, chat]);
    app.open("settings");
    app.open("threads");
    expect(app.remembered.has("threads")).toBe(false);
    expect(app.open("threads")).toEqual(["Home"]);
  });
});
