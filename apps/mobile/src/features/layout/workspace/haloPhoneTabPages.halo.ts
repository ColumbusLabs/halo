import { NAVIGATION_TAB_ORDER } from "./navigation-tab-order";
import type { WorkspaceTab } from "./workspace-tabs-state";

export type HaloPhoneTab = WorkspaceTab | "settings";
type Route = {
  readonly name: string;
  readonly key?: string;
  readonly params?: object | undefined;
};

/** The pages each iPhone tab showed above its list when the user last left it, used once. */
export const haloPhoneTabMemory = new Map<HaloPhoneTab, readonly Route[]>();

/** The routes above the tab's list: Settings for the settings tab, Home for the others. */
export function haloPhoneTabPages(workspace: readonly Route[], tab: HaloPhoneTab) {
  const list = workspace.findIndex(
    (route) => route.name === (tab === "settings" ? "Settings" : "Home"),
  );
  return list < 0 ? [] : workspace.slice(list + 1);
}

function stringParam(route: Route, key: string) {
  const value = (route.params as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * The routes for opening `target` from `current`: its list, plus the pages it showed when the user
 * left it. Opening the tab already on screen goes to its list. A remembered chat that can no
 * longer be opened is dropped with everything above it.
 */
export function haloPhoneTabRoutes(input: {
  readonly remembered: Map<HaloPhoneTab, readonly Route[]>;
  readonly current: HaloPhoneTab | undefined;
  readonly target: HaloPhoneTab;
  readonly workspace: readonly Route[];
  readonly list: readonly Route[];
  readonly threadOpens: (thread: { environmentId: string; threadId: string }) => boolean;
}): readonly Route[] {
  if (input.current === undefined || input.current === input.target) {
    input.remembered.delete(input.target);
    return input.list;
  }
  input.remembered.set(input.current, haloPhoneTabPages(input.workspace, input.current));
  const pages = input.remembered.get(input.target) ?? [];
  input.remembered.delete(input.target);
  const gone = pages.findIndex((route) => {
    const environmentId = stringParam(route, "environmentId");
    const threadId = stringParam(route, "threadId");
    return (
      route.name === "Thread" &&
      environmentId !== undefined &&
      threadId !== undefined &&
      !input.threadOpens({ environmentId, threadId })
    );
  });
  return [...input.list, ...(gone < 0 ? pages : pages.slice(0, gone))];
}

/** `state` with the target tab's remembered pages restored between its list and any sheets. */
export function haloPhoneTabState<State extends { readonly routes: readonly Route[] }>(
  state: State,
  input: Omit<Parameters<typeof haloPhoneTabRoutes>[0], "remembered" | "list"> & {
    readonly overlays: readonly Route[];
  },
) {
  const { overlays, ...rest } = input;
  const list = state.routes.slice(0, state.routes.length - overlays.length);
  const routes = [
    ...haloPhoneTabRoutes({ ...rest, remembered: haloPhoneTabMemory, list }),
    ...overlays,
  ];
  return { ...state, index: routes.length - 1, routes };
}

/** The tab on screen: Settings when its list is open, otherwise the selected tab. */
export function haloPhoneCurrentTab(
  workspace: readonly Route[],
  isTabActive: ((tab: WorkspaceTab) => boolean) | undefined,
): HaloPhoneTab | undefined {
  if (workspace.some((route) => route.name === "Settings")) return "settings";
  return NAVIGATION_TAB_ORDER.find((tab) => isTabActive?.(tab));
}
