import { useAtomValue } from "@effect/atom-react";
import { isCodexCloudProvider } from "@t3tools/client-runtime/state/codexCloud";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { ClockIcon, CloudIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import { openCodexCloud } from "../chat/CodexCloudLauncher.halo";
import { cn } from "~/lib/utils";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

const hasCodexCloudAvailableAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const configsByEnvironment = get(environmentPresentations.serverConfigsAtom);
  for (const [environmentId, providers] of providersByEnvironment) {
    const config = configsByEnvironment.get(environmentId);
    if (config?.haloCodexCloud === false) continue;
    if (providers.some(isCodexCloudProvider)) return true;
  }
  return false;
}).pipe(Atom.withLabel("halo-sidebar-has-codex-cloud"));

const connectedScheduledTaskEnvironmentIdsKeyAtom = Atom.make((get) => {
  const configs = get(environmentPresentations.serverConfigsAtom);
  return environmentIdsKey([...configs.keys()]);
}).pipe(Atom.withLabel("halo-sidebar-scheduled-task-env-ids"));

const sidebarScheduledTasksAtom = environmentAtomList(
  "halo-sidebar-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

const hasActiveScheduledTasksAtom = Atom.make((get) => {
  const key = get(connectedScheduledTaskEnvironmentIdsKeyAtom);
  if (key.length === 0) return false;
  const results = get(sidebarScheduledTasksAtom(key));
  for (const result of results) {
    if (result._tag === "Success" && result.value.tasks.some((task) => task.enabled)) {
      return true;
    }
  }
  return false;
}).pipe(Atom.withLabel("halo-sidebar-has-active-scheduled-tasks"));

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  projectScope: ReactNode;
  onScheduledTasks: () => void;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchClick: () => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

const actionClass =
  "relative flex h-[34px] w-full pointer-coarse:my-2.5 pointer-coarse:after:absolute pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:inset-x-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-(length:--halo-sidebar-font-size) text-sidebar-foreground/90 hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50";

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  onScheduledTasks,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchClick,
  onSearchKeyDown,
  isSearching,
  searchResultKeys,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const showCodexCloud = useAtomValue(hasCodexCloudAvailableAtom);
  const showScheduledTasks = useAtomValue(hasActiveScheduledTasksAtom);
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <div className="isolate flex flex-col gap-px pb-2">
      <div className="flex items-center gap-1 mb-1">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-normal text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
          <SearchIcon strokeWidth={1.6} className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <SidebarSearchInput
            inputRef={searchInputRef}
            query={searchQuery}
            onQueryChange={onSearchQueryChange}
            onClick={onSearchClick}
            onKeyDown={onSearchKeyDown}
            isSearching={isSearching}
            resultKeys={searchResultKeys}
            highlight={searchHighlight}
          />
          {isSearching ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label={gt`Clear thread search`}
              onClick={() => {
                onClearSearch();
                searchInputRef.current?.focus();
              }}
            >
              <XIcon className="size-3" />
            </Button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">{hasProjects ? projectScope : null}</div>
      </div>
      <SharedTooltipTrigger
        label={
          showNewThreadInProjectHint ? (
            <span className="flex flex-col gap-0.5">
              <span>{newThreadLabel}</span>
              <span className="text-muted-foreground">
                {newThreadInProjectShortcutLabel
                  ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                  : gt`New thread in current project: Shift+click`}
              </span>
            </span>
          ) : (
            newThreadLabel
          )
        }
        render={
          <button
            type="button"
            aria-label={gt`New thread`}
            className={actionClass}
            disabled={newThreadDisabled}
            onClick={onNewThread}
          />
        }
      >
        <SquarePenIcon aria-hidden strokeWidth={1.6} className="size-4" />
        {gt`New chat`}
      </SharedTooltipTrigger>
      {showCodexCloud ? (
        <button type="button" className={actionClass} onClick={() => openCodexCloud()}>
          <CloudIcon aria-hidden strokeWidth={1.6} className="size-4" />
          {gt`Codex Cloud`}
        </button>
      ) : null}
      {showScheduledTasks ? (
        <button type="button" className={actionClass} onClick={onScheduledTasks}>
          <ClockIcon aria-hidden strokeWidth={1.6} className="size-4" />
          {gt`Scheduled tasks`}
        </button>
      ) : null}
    </div>
  );
}

/** The part of the header that follows the highlighted result. */
function SidebarSearchInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onClick: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.isSearching),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    // Native search inputs clear on Escape even during IME composition.
    <SidebarInput
      ref={inputRef}
      nativeInput
      type="text"
      enterKeyHint="search"
      dir={textDirection(props.query) ?? "auto"}
      value={props.query}
      onChange={(event) => props.onQueryChange(event.currentTarget.value)}
      onClick={props.onClick}
      onKeyDown={props.onKeyDown}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={gt`Search threads`}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={resultsVisible}
      aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
      aria-activedescendant={
        resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
      }
      className="min-w-0 flex-1"
    />
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
