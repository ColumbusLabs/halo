import { describe, expect, it } from "vite-plus/test";

import { enabledNavigationTabs } from "./navigation-tab-order";
import { haloDockSelection, haloPhoneTabReopensChat } from "./halo-phone-tabs";
import { workspaceSelectionsIn, workspaceTabNavigationState } from "./workspace-tab-navigation";
import {
  NATIVE_WORKSPACE_TAB_SLOTS,
  initialWorkspaceTabsState,
  resolveWorkspaceTabOrder,
  workspaceTabForNativeSlot,
  workspaceTabsReducer,
} from "./workspace-tabs-state";

describe("Halo iPhone tabs", () => {
  it("keeps Issues and pull requests in distinct slots", () => {
    const order = enabledNavigationTabs(resolveWorkspaceTabOrder(undefined, true));
    expect(order).toEqual(["issues", "threads", "pullRequests", "usage"]);
    for (const tab of order) {
      const state = workspaceTabsReducer(initialWorkspaceTabsState(), { type: "select", tab });
      const slot = NATIVE_WORKSPACE_TAB_SLOTS[order.indexOf(state.selectedTab)];
      expect(workspaceTabForNativeSlot(order, slot!)).toBe(tab);
    }
    expect(haloDockSelection("issues", false)).toBe("issues");
    expect(haloDockSelection("pullRequests", false)).toBe("settings");
    expect(haloDockSelection("issues", true)).toBe("settings");
  });

  it("leaves other devices on upstream's order", () => {
    expect(resolveWorkspaceTabOrder(undefined)).not.toContain("workspace");
  });

  it("never reopens a chat when tapping a bottom tab on Halo iPhone", () => {
    expect(haloPhoneTabReopensChat(true)).toBe(false);
    expect(haloPhoneTabReopensChat(false)).toBe(true);

    const home = { key: "home", name: "Home" };
    const thread = {
      key: "thread",
      name: "Thread",
      params: { environmentId: "env", threadId: "thread-a" },
    };
    const selections = workspaceSelectionsIn([home, thread], {});
    const check = { thread: () => true, pullRequest: () => true, issue: () => true };
    const options = {
      columns: false,
      fromAnotherTab: haloPhoneTabReopensChat(true),
      check,
    };
    const names = (state: { routes: readonly { name: string }[] }) =>
      state.routes.map((route) => route.name);

    for (const tab of ["threads", "issues", "usage"] as const) {
      expect(
        names(workspaceTabNavigationState({ routes: [home, thread] }, tab, selections, options)),
      ).toEqual(["Home"]);
    }
    expect(
      names(
        workspaceTabNavigationState({ routes: [home, thread] }, "settings", selections, options),
      ),
    ).toEqual(["Home", "Settings"]);
  });
});
