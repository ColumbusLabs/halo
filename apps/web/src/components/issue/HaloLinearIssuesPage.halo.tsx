import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  issueTrackerBindings,
  issueTrackerConnectFailure,
} from "@t3tools/client-runtime/state/issue-trackers";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  IssueTrackerKind,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts/issue";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useSearch } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ArrowDownUpIcon,
  ExternalLinkIcon,
  FolderIcon,
  LogOutIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { readLastUsedProjectKey, useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { ensureLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { LinearIcon } from "../Icons";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  haloLinearClient,
  initialFilters,
  LinearFailure,
  type LinearChoice,
  type LinearClient,
  type LinearDetail,
  type LinearFilters,
  type LinearIssue,
  type LinearWorkspace,
} from "./haloLinearApi.halo";
import {
  HaloLinearIssueSheet,
  HaloLinearMenu,
  useHaloLinearError,
  useHaloLinearPriorities,
} from "./HaloLinearIssueSheet.halo";
import { IssuesPage, type IssuesSearch } from "./IssuesPage";

const LINEAR_KIND = IssueTrackerKind.make("linear");
const LINEAR_NAME = "Linear";
const LINEAR_SECURITY_URL = "https://linear.app/settings/account/security";

export type IssuesViewMode = "linear" | "trackers";

export interface HaloIssuesViewState {
  readonly viewMode: IssuesViewMode;
  readonly preferredMode: IssuesViewMode;
  readonly trackerKey: string | null;
}

/**
 * Identifies URL search params that target the upstream project-bound Trackers view:
 * any non-Linear tracker link, or a project-bound Linear issue link (`selectedProjectId`,
 * `scope`, and `key`). Plain `/issues` or unbound `tracker=linear` returns `null`.
 */
export function trackerSelectionKey(search: Partial<IssuesSearch>): string | null {
  if (search.tracker === undefined) return null;
  if (search.tracker !== "linear") {
    return JSON.stringify([
      search.selectedEnvironmentId ?? "",
      search.selectedProjectId ?? "",
      search.selectedHost ?? "",
      search.tracker,
      search.scope ?? "",
      search.key ?? "",
    ]);
  }
  if (search.selectedProjectId && search.scope && search.key) {
    return JSON.stringify([
      search.selectedEnvironmentId ?? "",
      search.selectedProjectId,
      search.selectedHost ?? "",
      search.tracker,
      search.scope,
      search.key,
    ]);
  }
  return null;
}

export function initialHaloIssuesViewState(search: Partial<IssuesSearch>): HaloIssuesViewState {
  const trackerKey = trackerSelectionKey(search);
  const mode: IssuesViewMode = trackerKey !== null ? "trackers" : "linear";
  return { viewMode: mode, preferredMode: mode, trackerKey };
}

export function reconcileHaloIssuesViewState(
  state: HaloIssuesViewState,
  search: Partial<IssuesSearch>,
): HaloIssuesViewState {
  const nextTrackerKey = trackerSelectionKey(search);
  if (nextTrackerKey === state.trackerKey) return state;
  if (nextTrackerKey !== null) {
    return {
      viewMode: "trackers",
      preferredMode: state.preferredMode,
      trackerKey: nextTrackerKey,
    };
  }
  return {
    viewMode: state.preferredMode,
    preferredMode: state.preferredMode,
    trackerKey: null,
  };
}

export function setManualHaloIssuesViewMode(
  state: HaloIssuesViewState,
  mode: IssuesViewMode,
): HaloIssuesViewState {
  if (state.viewMode === mode && state.preferredMode === mode) return state;
  return {
    viewMode: mode,
    preferredMode: mode,
    trackerKey: state.trackerKey,
  };
}

function buildIssueChatPrompt(issue: LinearIssue | LinearDetail): string {
  const lines = [`Work on Linear issue ${issue.identifier}: ${issue.title}`];
  if ("url" in issue && issue.url) {
    lines.push(issue.url);
  }
  if ("description" in issue && issue.description?.trim()) {
    lines.push("", issue.description.trim());
  }
  return lines.join("\n");
}

function isFiltersModified(filters: LinearFilters): boolean {
  return (
    filters.team !== initialFilters.team ||
    filters.project !== initialFilters.project ||
    filters.assignee !== initialFilters.assignee ||
    filters.label !== initialFilters.label ||
    filters.status !== initialFilters.status ||
    filters.priority !== initialFilters.priority ||
    filters.sort !== initialFilters.sort
  );
}

/**
 * Halo's primary desktop/web Issues surface.
 *
 * Uses the server-synced Linear API key (shared with iPhone and MCP agents) through
 * `/api/halo/linear/graphql`, and offers a clean toggle to upstream `IssuesPage` for
 * GitHub / Jira / project-bound trackers.
 */
export function HaloLinearIssuesPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/issues" });
  const [viewState, setViewState] = useState<HaloIssuesViewState>(() =>
    initialHaloIssuesViewState(search),
  );
  const activeViewState = reconcileHaloIssuesViewState(viewState, search);
  if (activeViewState !== viewState) {
    setViewState(activeViewState);
  }
  const { viewMode } = activeViewState;

  const setManualViewMode = (mode: IssuesViewMode) => {
    setViewState((current) =>
      setManualHaloIssuesViewMode(reconcileHaloIssuesViewState(current, search), mode),
    );
  };

  const viewSwitcher = (
    <ToggleGroup
      aria-label={gt`Issues source`}
      variant="segmented"
      value={[viewMode]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "linear" || value === "trackers") {
          setManualViewMode(value);
        }
      }}
    >
      <Toggle value="linear">
        <span className="inline-flex items-center gap-1.5">
          <LinearIcon className="size-3.5" aria-hidden />
          {LINEAR_NAME}
        </span>
      </Toggle>
      <Toggle value="trackers">{gt`Trackers`}</Toggle>
    </ToggleGroup>
  );

  if (viewMode === "trackers") {
    return (
      <div className="relative flex min-h-0 flex-1">
        <div className="pointer-events-auto absolute top-2 left-1/2 z-20 -translate-x-1/2 [-webkit-app-region:no-drag]">
          {viewSwitcher}
        </div>
        <IssuesPage />
      </div>
    );
  }

  return (
    <HaloLinearIssuesWorkspace
      viewSwitcher={viewSwitcher}
      onSwitchToTrackers={() => setManualViewMode("trackers")}
    />
  );
}

function HaloLinearIssuesWorkspace({
  viewSwitcher,
  onSwitchToTrackers,
}: {
  readonly viewSwitcher: React.ReactNode;
  readonly onSwitchToTrackers: () => void;
}) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const connectedEnvironments = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const environmentId: EnvironmentId | null =
    connectedEnvironments.find((env) => env.environmentId === primaryEnvironmentId)
      ?.environmentId ??
    connectedEnvironments[0]?.environmentId ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  const connectionsQuery = useEnvironmentQuery(
    environmentId ? issueTrackerEnvironment.connections({ environmentId, input: {} }) : null,
  );
  const linearData = connectionsQuery.data;
  const linearPrimary = linearData?.trackers.find((t) => t.tracker === LINEAR_KIND);
  const linearConnection = linearPrimary?.connected
    ? linearPrimary
    : ((linearData?.accounts ?? []).find((a) => a.tracker === LINEAR_KIND && a.connected) ??
      linearPrimary ??
      null);

  // A failed credential probe leaves the stored account connected but omits its identity.
  // Only a verified change within the same account slot should discard an open editor.
  const scope = JSON.stringify([
    environmentId,
    linearConnection?.connected === true,
    linearConnection?.accountId,
  ]);
  const account = linearConnection?.account;
  const workspace = linearConnection?.workspace;
  const [identity, setIdentity] = useState({ scope, account, workspace, revision: 0 });
  const replaced =
    scope !== identity.scope ||
    (account && identity.account && account !== identity.account) ||
    (workspace && identity.workspace && workspace !== identity.workspace);
  if (replaced) {
    setIdentity({ scope, account, workspace, revision: identity.revision + 1 });
  } else if ((account && !identity.account) || (workspace && !identity.workspace)) {
    setIdentity({
      ...identity,
      account: account ?? identity.account,
      workspace: workspace ?? identity.workspace,
    });
  }

  return (
    <HaloLinearSession
      key={identity.revision}
      identityKnown={!!identity.account}
      environmentId={environmentId}
      linearConnection={linearConnection}
      connectionsQuery={connectionsQuery}
      viewSwitcher={viewSwitcher}
      onSwitchToTrackers={onSwitchToTrackers}
    />
  );
}

function HaloLinearSession({
  identityKnown,
  environmentId,
  linearConnection,
  connectionsQuery,
  viewSwitcher,
  onSwitchToTrackers,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly identityKnown: boolean;
  readonly linearConnection: IssueTrackerConnection | null;
  readonly connectionsQuery: EnvironmentQueryView<IssueTrackerConnectionList>;
  readonly viewSwitcher: React.ReactNode;
  readonly onSwitchToTrackers: () => void;
}) {
  const gt = useGT();
  const connectTracker = useAtomCommand(issueTrackerEnvironment.connect, {
    reportFailure: false,
  });
  const [api] = useState(() =>
    environmentId
      ? haloLinearClient({ environmentId, accountId: linearConnection?.accountId ?? null })
      : null,
  );
  const [proxyStatus, setProxyStatus] = useState<boolean | null | { missingAt: number }>(null);
  const [connectState, setConnectState] = useState<"saving" | "discovering" | "failed" | null>(
    null,
  );
  const retriedProxyDisconnect = useRef(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const linearConnected = linearConnection?.connected === true;
  const statusRequest = useRef(0);
  const connecting = connectState === "saving" || connectState === "discovering";
  const confirmed = !connectionsQuery.isPending && connectionsQuery.isSuccess && linearConnected;
  if (connectState === "discovering" && confirmed) {
    setConnectState(null);
    setProxyStatus(null);
  }
  if (
    proxyStatus &&
    typeof proxyStatus === "object" &&
    confirmed &&
    !connecting &&
    connectionsQuery.dataUpdatedAt > proxyStatus.missingAt
  ) {
    setProxyStatus(null);
    setConnectState(null);
  }

  const probeStatus =
    !connectionsQuery.isPending &&
    connectState !== "saving" &&
    (!linearConnected || (connectState === "discovering" && !confirmed));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Probe the secret store for an iPhone-synced key when the tracker list refreshes.
  useEffect(() => {
    if (!api || !probeStatus) return;
    const id = ++statusRequest.current;
    const publishStatus = (connected: boolean) => {
      if (statusRequest.current !== id) return;
      if (!connected) api.clearCache?.();
      setConnectState((current) =>
        connected ? null : current === "discovering" ? "failed" : current,
      );
      setProxyStatus(connected);
    };
    void api.status().then(
      (result) => publishStatus(result.connected),
      () => publishStatus(false),
    );
    return () => {
      statusRequest.current++;
    };
  }, [
    api,
    probeStatus,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A refreshed tracker list can signal a new iPhone key even if Linear is still absent.
    connectionsQuery.dataUpdatedAt,
  ]);

  const isConnected = proxyStatus === true || (proxyStatus === null && linearConnected);
  const initialViewer = useRef<{ user: string; org: string } | null>(null);
  const [identityCheck, setIdentityCheck] = useState<"unknown" | "same" | "changed" | "failed">(
    identityKnown ? "same" : "unknown",
  );
  const checkIdentity = isConnected && identityKnown && identityCheck === "unknown";
  const blockList = checkIdentity || identityCheck === "failed";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A default credential can change between an unidentified workspace load and the first successful tracker probe.
  useEffect(() => {
    if (!api || !checkIdentity) return;
    let active = true;
    const prior = initialViewer.current;
    void api.verify().then(
      ({ viewer, organization }) => {
        if (!active) return;
        if (viewer.id === prior?.user && organization.id === prior.org) {
          setIdentityCheck("same");
        } else {
          api.clearCache?.();
          setIdentityCheck("changed");
        }
      },
      () => {
        if (active) setIdentityCheck("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [api, checkIdentity]);

  const checkingConnection =
    environmentId !== null &&
    !connecting &&
    !linearConnected &&
    proxyStatus === null &&
    connectionsQuery.isPending;

  const handleProxyDisconnect = useStableCallback(() => {
    if (disconnecting || !isConnected) return;
    statusRequest.current++;
    api?.clearCache?.();
    setProxyStatus({ missingAt: connectionsQuery.dataUpdatedAt });
    // A proxy that keeps returning 404 must not trigger an endless refresh/remount cycle.
    if (!retriedProxyDisconnect.current && !connectionsQuery.isPending) {
      retriedProxyDisconnect.current = true;
      connectionsQuery.refresh();
    }
  });

  const handleConnect = async (token: string): Promise<string | null> => {
    if (!environmentId) return gt`Connect a server environment first.`;
    statusRequest.current++;
    if (!linearConnected) setProxyStatus(false);
    setConnectState("saving");
    const result = await connectTracker({
      environmentId,
      input: { tracker: LINEAR_KIND, token },
    });
    if (result._tag === "Success") {
      // The command refreshes connections. Mounting before it returns the account would
      // load the default account first, then repeat both queries for the selected account.
      api?.clearCache?.();
      retriedProxyDisconnect.current = false;
      setConnectState("discovering");
      return null;
    }
    setConnectState(null);
    const failure = squashAtomCommandFailure(result);
    return issueTrackerConnectFailure(failure) ?? gt`Could not connect Linear.`;
  };

  const handleDisconnect = async () => {
    if (!environmentId || disconnecting) return;
    setDisconnecting(true);
    const result = await connectTracker({
      environmentId,
      input: {
        tracker: LINEAR_KIND,
        token: null,
        ...(linearConnection?.accountId ? { accountId: linearConnection.accountId } : {}),
      },
    });
    setDisconnecting(false);
    setDisconnectOpen(false);
    if (result._tag === "Success") {
      statusRequest.current++;
      api?.clearCache?.();
      setProxyStatus(false);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not disconnect Linear`,
      description: issueTrackerConnectFailure(failure) ?? gt`The server refused the request.`,
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("issues", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <WorkspacePageHeader electron={isElectron} className="relative bg-background">
            <WorkspaceBreadcrumb ariaLabel={gt`Issues breadcrumb`}>
              <WorkspaceBreadcrumbItem current>
                <h1 className="truncate">{gt`Issues`}</h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            <div className="flex min-w-0 flex-1 justify-center [-webkit-app-region:no-drag]">
              {viewSwitcher}
            </div>
            <div className="w-20 shrink-0" />
          </WorkspacePageHeader>

          {checkingConnection ? (
            <div className="flex flex-1 items-center justify-center text-muted-foreground">
              <Spinner className="size-5" />
            </div>
          ) : isConnected && api && environmentId ? (
            <HaloLinearConnectedList
              key={identityCheck === "changed" ? "replacement" : "initial"}
              api={api}
              hidden={blockList}
              onWorkspaceLoaded={({ viewer, organization }) => {
                initialViewer.current ??= { user: viewer.id, org: organization.id };
              }}
              environmentId={environmentId}
              connectionsData={connectionsQuery.data}
              onRequestDisconnect={() => setDisconnectOpen(true)}
              onResetDisconnectRetry={() => {
                retriedProxyDisconnect.current = false;
              }}
              onDisconnectedByServer={handleProxyDisconnect}
            />
          ) : (
            <HaloLinearConnectCard
              hasEnvironment={environmentId !== null}
              busy={connecting}
              discoveryFailed={connectState === "failed"}
              onConnect={handleConnect}
              onSwitchToTrackers={onSwitchToTrackers}
            />
          )}
        </div>
      </div>

      {blockList && isConnected ? (
        <AlertDialog open>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Issues`}</AlertDialogTitle>
              <AlertDialogDescription>
                {identityCheck === "failed" ? (
                  gt`Couldn’t reach Linear right now. Try again.`
                ) : (
                  <Spinner />
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={onSwitchToTrackers}>{gt`Trackers`}</Button>
              {identityCheck === "failed" ? (
                <Button onClick={() => setIdentityCheck("unknown")}>{gt`Refresh issues`}</Button>
              ) : null}
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}

      <AlertDialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Disconnect Linear?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`Removes the saved Linear API key from this server. Your Linear issues will not be changed.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
            >
              {disconnecting ? <Spinner className="size-3.5" /> : null}
              {gt`Disconnect`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}

function HaloLinearConnectCard({
  hasEnvironment,
  busy,
  discoveryFailed,
  onConnect,
  onSwitchToTrackers,
}: {
  readonly hasEnvironment: boolean;
  readonly busy: boolean;
  readonly discoveryFailed: boolean;
  readonly onConnect: (token: string) => Promise<string | null>;
  readonly onSwitchToTrackers: () => void;
}) {
  const gt = useGT();
  const [token, setToken] = useState("");
  const [failureMessage, setFailureMessage] = useState("");
  const error = discoveryFailed ? gt`Could not connect Linear.` : failureMessage;

  const submit = async () => {
    const trimmed = token.trim();
    if (busy || !trimmed) return;
    setFailureMessage("");
    const failure = await onConnect(trimmed);
    if (failure) {
      setFailureMessage(failure);
    } else {
      setToken("");
    }
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
      <div className="flex w-full max-w-md flex-col gap-5 rounded-xl border border-border/60 bg-card/40 p-6">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40">
            <LinearIcon className="size-5 text-foreground" aria-hidden />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">{gt`Connect Linear`}</h2>
            <p className="text-xs text-muted-foreground">
              {gt`Synced across Desktop, iPhone, and MCP agents.`}
            </p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-muted-foreground">
          {gt`Paste a Linear personal API key here, or connect from Halo on iPhone to sync automatically. The key is stored securely on your server and never exposed to the browser.`}
        </p>

        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={busy || !hasEnvironment}
            aria-label={gt`Linear personal API key`}
            placeholder={gt`lin_api_…`}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            font="mono"
          />
          {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              size="sm"
              className="flex-1"
              disabled={busy || !hasEnvironment || !token.trim()}
            >
              {busy ? <Spinner className="size-3.5" /> : null}
              {gt`Connect Linear`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void ensureLocalApi().shell.openExternal(LINEAR_SECURITY_URL)}
            >
              {gt`Get API key`}
              <ExternalLinkIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
        </form>

        <div className="border-t border-border/50 pt-3">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            className="w-full"
            onClick={onSwitchToTrackers}
          >
            {gt`View GitHub & project-bound trackers instead`}
          </Button>
        </div>
      </div>
    </div>
  );
}

const HaloLinearIssueRow = memo(function HaloLinearIssueRow({
  item,
  isSelected,
  priorities,
  onSelect,
  onStartChat,
}: {
  readonly item: LinearIssue;
  readonly isSelected: boolean;
  readonly priorities: ReadonlyArray<LinearChoice>;
  readonly onSelect: (item: LinearIssue) => void;
  readonly onStartChat: (item: LinearIssue) => void;
}) {
  const gt = useGT();
  const resolveNow = useMessages();
  const priorityName = item.priority ? priorities[item.priority]?.name : null;
  const meta = [item.project?.name ?? item.team.name, item.assignee?.name, priorityName]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className={cn(
        "group flex items-center gap-2 px-3 py-2.5 transition-colors first:rounded-t-xl last:rounded-b-xl",
        isSelected ? "bg-accent" : "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelect(item)}
        className="flex min-w-0 flex-1 flex-col gap-0.5 text-left outline-none"
      >
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: item.state.color }}
          />
          <span className="shrink-0 font-mono text-2xs font-medium text-muted-foreground">
            {item.identifier}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {item.title}
          </span>
          <span className="hidden shrink-0 text-2xs text-muted-foreground sm:inline">
            {formatRelativeTimeLabel(item.updatedAt, resolveNow)}
          </span>
        </div>
        <div className="flex items-center gap-2 pl-4 text-xs text-muted-foreground">
          <span className="shrink-0">{item.state.name}</span>
          {meta ? (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate">{meta}</span>
            </>
          ) : null}
        </div>
      </button>
      <span className="shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Start chat from ${{ id: item.identifier }}`}
          title={gt`Start chat from issue`}
          onClick={() => onStartChat(item)}
        >
          <MessageSquarePlusIcon className="size-3.5" aria-hidden />
        </Button>
      </span>
    </div>
  );
});

export function HaloLinearConnectedList({
  api,
  environmentId,
  connectionsData,
  onRequestDisconnect,
  onDisconnectedByServer,
  onResetDisconnectRetry,
  onWorkspaceLoaded,
  hidden,
}: {
  readonly api: LinearClient;
  readonly environmentId: EnvironmentId;
  readonly connectionsData: IssueTrackerConnectionList | null;
  readonly onRequestDisconnect: () => void;
  readonly onDisconnectedByServer: () => void;
  readonly onResetDisconnectRetry?: () => void;
  readonly onWorkspaceLoaded?: (workspace: LinearWorkspace) => void;
  readonly hidden?: boolean;
}) {
  const gt = useGT();
  const describe = useHaloLinearError();
  const priorities = useHaloLinearPriorities();
  const projects = useProjects();
  const handleNewThread = useNewThreadHandler();

  const [searchInput, setSearchInput] = useState("");
  const query = useDebouncedValue(searchInput.trim(), 300);
  const [filters, setFilters] = useState<LinearFilters>(initialFilters);
  const [workspace, setWorkspace] = useState<LinearWorkspace | null>(null);
  const [workspaceError, setWorkspaceError] = useState("");
  const workspaceLoadRef = useRef<object | null>(null);
  const [items, setItems] = useState<readonly LinearIssue[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [selectedIssue, setSelectedIssue] = useState<LinearIssue | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [chatPickerIssue, setChatPickerIssue] = useState<LinearIssue | LinearDetail | null>(null);

  const requestRef = useRef(0);
  const activeRequestRef = useRef(false);
  const loadedPagesRef = useRef(1);
  const filterKey = JSON.stringify([environmentId, filters, query]);
  const [loadedKey, setLoadedKey] = useState("");

  const ready = workspace !== null && loadedKey !== "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-arm connection recovery only after both proxy reads succeed, so a persistent 404 on either cannot loop.
  useEffect(() => {
    if (ready) onResetDisconnectRetry?.();
  }, [ready, onResetDisconnectRetry]);

  const envProjects = projects.filter((project) => project.environmentId === environmentId);
  const allProjects = envProjects.length > 0 ? envProjects : projects;

  const startChatForProject = (
    project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
    issue: LinearIssue | LinearDetail,
  ) => {
    void handleNewThread(scopeProjectRef(project.environmentId, project.id), {
      prompt: buildIssueChatPrompt(issue),
    });
  };

  const handleStartChat = (issue: LinearIssue | LinearDetail) => {
    if (allProjects.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`No projects available`,
        description: gt`Open or add a project first to start a chat from this issue.`,
      });
      return;
    }

    // Prefer a project explicitly bound to this Linear team key.
    if (connectionsData) {
      const bindings = issueTrackerBindings(connectionsData);
      for (const project of envProjects) {
        const binding = bindings[project.id];
        if (
          binding?.tracker === LINEAR_KIND &&
          (binding.scope === issue.team.key || binding.additionalScopes?.includes(issue.team.key))
        ) {
          startChatForProject(project, issue);
          return;
        }
      }
    }

    if (allProjects.length === 1 && allProjects[0]) {
      startChatForProject(allProjects[0], issue);
      return;
    }

    setChatPickerIssue(issue);
  };

  // Kept apart from the list's request, which is dropped when the filters change.
  const loadWorkspace = (force = false) => {
    if (workspaceLoadRef.current && !force) return;
    const token = {};
    workspaceLoadRef.current = token;
    setWorkspaceError("");
    void api.workspace(force ? { force: true } : undefined).then(
      (next) => {
        if (workspaceLoadRef.current !== token) return;
        workspaceLoadRef.current = null;
        onWorkspaceLoaded?.(next);
        setWorkspace(next);
      },
      (e) => {
        if (workspaceLoadRef.current !== token) return;
        workspaceLoadRef.current = null;
        if (e instanceof LinearFailure && e.reason === "disconnected") {
          onDisconnectedByServer();
        } else {
          setWorkspaceError(describe(e));
        }
      },
    );
  };

  const handleSelectIssue = (item: LinearIssue) => {
    setSelectedIssue(item);
    if (!workspace) loadWorkspace();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A load that finishes after leaving must not change another server's connection state.
  useEffect(
    () => () => {
      workspaceLoadRef.current = null;
    },
    [],
  );

  const fetchIssues = async (
    id: number,
    targetApi: LinearClient,
    targetFilters: LinearFilters,
    targetQuery: string,
    targetKey: string,
    mode: "more" | "refresh" | "sync" | "filter",
  ) => {
    if (!workspace || mode === "refresh") loadWorkspace(mode === "refresh");
    const listOpts = mode === "refresh" ? { force: true } : undefined;
    const page = await targetApi.list(
      targetFilters,
      targetQuery,
      mode === "more" ? cursor : null,
      listOpts,
    );
    if (id !== requestRef.current) return;

    let last = page;
    let count = mode === "more" ? loadedPagesRef.current + 1 : 1;
    const pages = [page];
    const targetPages = loadedKey === targetKey ? loadedPagesRef.current : 1;
    while (count < targetPages && last.pageInfo.hasNextPage && last.pageInfo.endCursor) {
      last = await targetApi.list(targetFilters, targetQuery, last.pageInfo.endCursor, listOpts);
      if (id !== requestRef.current) return;
      pages.push(last);
      count += 1;
    }
    loadedPagesRef.current = count;

    const merged = new Map((mode === "more" ? items : []).map((item) => [item.id, item]));
    for (const slice of pages) {
      for (const item of slice.nodes) merged.set(item.id, item);
    }
    setItems([...merged.values()]);
    setLoadedKey(targetKey);
    setErrorState(null);
    setCursor(last.pageInfo.hasNextPage ? last.pageInfo.endCursor : null);
  };

  const load = async (mode: "more" | "refresh" | "sync") => {
    if (activeRequestRef.current && mode === "more") return;
    if (mode === "refresh") onResetDisconnectRetry?.();
    const id = ++requestRef.current;
    activeRequestRef.current = true;
    setManualBusy(true);
    setErrorState(null);
    try {
      await fetchIssues(id, api, filters, query, filterKey, mode);
    } catch (e) {
      if (id === requestRef.current) {
        if (e instanceof LinearFailure && e.reason === "disconnected") {
          onDisconnectedByServer();
        } else {
          setErrorState({ key: filterKey, message: describe(e) });
        }
      }
    }
    if (id === requestRef.current) {
      setManualBusy(false);
      activeRequestRef.current = false;
    }
  };

  const onSaved = useStableCallback((saved?: LinearDetail) => {
    if (saved) {
      setItems((current) =>
        current.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)),
      );
      setSelectedIssue((current) =>
        current?.id === saved.id ? { ...current, ...saved } : current,
      );
    }
    void load("sync");
  });

  const onCommented = useStableCallback(() => {
    void load("sync");
  });

  const syncIssues = useEffectEvent(
    async (
      id: number,
      targetApi: LinearClient,
      targetFilters: LinearFilters,
      targetQuery: string,
      targetKey: string,
    ) => {
      try {
        await fetchIssues(id, targetApi, targetFilters, targetQuery, targetKey, "filter");
      } catch (e) {
        if (id === requestRef.current) {
          if (e instanceof LinearFailure && e.reason === "disconnected") {
            onDisconnectedByServer();
          } else {
            setErrorState({ key: targetKey, message: describe(e) });
          }
        }
      }
      if (id === requestRef.current) {
        setManualBusy(false);
        activeRequestRef.current = false;
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reloads issues when server filters or search query change.
  useEffect(() => {
    const id = ++requestRef.current;
    activeRequestRef.current = true;
    void syncIssues(id, api, filters, query, filterKey);
    return () => {
      requestRef.current += 1;
      activeRequestRef.current = false;
    };
  }, [api, filters, query, filterKey]);

  const error = errorState?.key === filterKey ? errorState.message : "";
  const busy = manualBusy || (loadedKey !== filterKey && !error);
  const visible = loadedKey === filterKey ? items : [];
  const allLabel = gt`All`;
  const openLabel = gt`Open`;
  const archivedLabel = gt`Archived`;
  const noProjectLabel = gt`No project`;
  const unassignedLabel = gt`Unassigned`;
  const recentlyUpdatedLabel = gt`Recently updated`;
  const recentlyCreatedLabel = gt`Recently created`;
  const team = filters.team;
  const filtersLoading = !workspace && !workspaceError;

  const statusChoices = [
    { id: "open", name: openLabel },
    { id: "archived", name: archivedLabel },
    ...(workspace?.states ?? [])
      .filter((s) => !team || s.team.id === team)
      .map((s) => ({
        ...s,
        name: team ? s.name : `${s.team.name} · ${s.name}`,
      })),
  ];
  const projectChoices = [
    { id: "none", name: noProjectLabel },
    ...(workspace?.projects ?? []).filter((p) => !team || p.teams.nodes.some((t) => t.id === team)),
  ];
  const assigneeChoices = [{ id: "none", name: unassignedLabel }, ...(workspace?.users ?? [])];
  const labelChoices = (workspace?.labels ?? []).filter(
    (l) => !team || !l.team || l.team.id === team,
  );
  const sortChoices = [
    { id: "updatedAt", name: recentlyUpdatedLabel },
    { id: "createdAt", name: recentlyCreatedLabel },
  ];

  const lastUsedKey = chatPickerIssue !== null ? readLastUsedProjectKey() : null;
  const sortedPickerProjects =
    chatPickerIssue === null
      ? []
      : [...allProjects].toSorted((left, right) => {
          const leftRecent = `${left.environmentId}:${left.id}` === lastUsedKey ? 0 : 1;
          const rightRecent = `${right.environmentId}:${right.id}` === lastUsedKey ? 0 : 1;
          return leftRecent - rightRecent || left.title.localeCompare(right.title);
        });

  return (
    <div className={cn("flex min-h-0 flex-1 overflow-hidden", hidden && "invisible")}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-3 py-4">
            {/* Workspace title + actions bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <LinearIcon className="size-4 shrink-0 text-foreground/80" aria-hidden />
                <span className="truncate text-sm font-semibold text-foreground">
                  {workspace?.organization.name ?? LINEAR_NAME}
                </span>
                {workspace?.viewer.name ? (
                  <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                    · {workspace.viewer.name}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={onRequestDisconnect}
                  aria-label={gt`Disconnect Linear`}
                >
                  <LogOutIcon className="size-3.5" aria-hidden />
                  <span className="hidden sm:inline">{gt`Disconnect`}</span>
                </Button>
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label={gt`Refresh issues`}
                  disabled={busy}
                  onClick={() => void load("refresh")}
                >
                  <RefreshIcon size="sm" refreshing={busy} />
                </Button>
                <Button
                  size="xs"
                  disabled={!workspace?.teams.length}
                  onClick={() => setCreatingNew(true)}
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                  {gt`New issue`}
                </Button>
              </div>
            </div>

            {/* Search + Filters */}
            <div className="flex flex-col gap-2">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  size="compact"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  aria-label={gt`Search Linear issues`}
                  placeholder={gt`Search issues by title, description, or ID (e.g. ENG-42)…`}
                />
                {searchInput ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Clear search`}
                      onClick={() => setSearchInput("")}
                    >
                      <XIcon className="size-3.5" aria-hidden />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="xs"
                  disabled={!workspace}
                  variant={
                    workspace && filters.assignee === workspace.viewer.id ? "secondary" : "outline"
                  }
                  onClick={() => {
                    if (!workspace) return;
                    setFilters({
                      ...filters,
                      assignee: filters.assignee === workspace.viewer.id ? "" : workspace.viewer.id,
                    });
                  }}
                >
                  <span className="font-normal">{gt`Mine`}</span>
                </Button>
                <HaloLinearMenu
                  title={gt`Status`}
                  value={filters.status}
                  loading={filtersLoading}
                  choices={statusChoices}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(status) => setFilters({ ...filters, status })}
                />
                <HaloLinearMenu
                  title={gt`Team`}
                  value={team}
                  loading={filtersLoading}
                  choices={workspace?.teams ?? []}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(nextTeam) =>
                    setFilters({
                      ...filters,
                      team: nextTeam,
                      project: "",
                      status: "open",
                      label: "",
                    })
                  }
                />
                <HaloLinearMenu
                  title={gt`Project`}
                  value={filters.project}
                  loading={filtersLoading}
                  choices={projectChoices}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(project) => setFilters({ ...filters, project })}
                />
                <HaloLinearMenu
                  title={gt`Assignee`}
                  value={filters.assignee}
                  loading={filtersLoading}
                  choices={assigneeChoices}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(assignee) => setFilters({ ...filters, assignee })}
                />
                <HaloLinearMenu
                  title={gt`Priority`}
                  value={filters.priority}
                  choices={priorities}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(priority) => setFilters({ ...filters, priority })}
                />
                <HaloLinearMenu
                  title={gt`Label`}
                  value={filters.label}
                  loading={filtersLoading}
                  choices={labelChoices}
                  empty={allLabel}
                  nameWhenEmpty
                  onChange={(label) => setFilters({ ...filters, label })}
                />
                <HaloLinearMenu
                  title={gt`Sort`}
                  value={filters.sort}
                  leading={<ArrowDownUpIcon className="size-3 shrink-0 opacity-60" aria-hidden />}
                  choices={sortChoices}
                  onChange={(sort) => setFilters({ ...filters, sort })}
                />
                {isFiltersModified(filters) ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => setFilters(initialFilters)}
                  >
                    <RotateCcwIcon className="size-3" aria-hidden />
                    {gt`Reset`}
                  </Button>
                ) : null}
              </div>
            </div>

            {error || workspaceError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
                {error || workspaceError}
              </div>
            ) : null}

            {/* Issues list */}
            {busy && visible.length === 0 ? (
              <div className="flex items-center justify-center py-16 text-muted-foreground">
                <Spinner className="size-5" />
              </div>
            ) : visible.length === 0 && !error ? (
              <div className="py-16 text-center text-sm text-muted-foreground">
                {gt`No matching Linear issues`}
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-border/50 rounded-xl border border-border/60 bg-card/20">
                {visible.map((item) => (
                  <HaloLinearIssueRow
                    key={item.id}
                    item={item}
                    isSelected={selectedIssue?.id === item.id}
                    priorities={priorities}
                    onSelect={handleSelectIssue}
                    onStartChat={handleStartChat}
                  />
                ))}
              </div>
            )}

            {cursor && loadedKey === filterKey ? (
              <div className="flex justify-center pt-1 pb-4">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void load("more")}
                >
                  {busy ? <Spinner className="size-3.5" /> : null}
                  {gt`Load more`}
                </Button>
              </div>
            ) : null}
          </WorkspacePageContainer>
        </div>
      </div>

      {/* Inline detail panel for selected issue */}
      {selectedIssue ? (
        <HaloLinearIssueSheet
          api={api}
          workspace={workspace}
          workspaceError={workspaceError}
          filters={filters}
          issue={selectedIssue}
          presentation="inline"
          onStartChat={handleStartChat}
          onSaved={onSaved}
          onCommented={onCommented}
          onClose={() => setSelectedIssue(null)}
        />
      ) : null}

      {/* Dialog modal for creating a new Linear issue */}
      {creatingNew && workspace ? (
        <HaloLinearIssueSheet
          api={api}
          workspace={workspace}
          filters={filters}
          issue="new"
          presentation="dialog"
          onSaved={onSaved}
          onClose={() => setCreatingNew(false)}
        />
      ) : null}

      {/* Project picker when starting a chat with multiple workspaces */}
      <Dialog
        open={chatPickerIssue !== null}
        onOpenChange={(open) => {
          if (!open) setChatPickerIssue(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {gt`Start chat for ${{ id: chatPickerIssue?.identifier ?? "" }}`}
            </DialogTitle>
            <DialogDescription>{gt`Choose a project workspace for this thread.`}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex max-h-64 flex-col gap-1">
              {sortedPickerProjects.map((project) => (
                <button
                  key={`${project.environmentId}:${project.id}`}
                  type="button"
                  onClick={() => {
                    const issue = chatPickerIssue;
                    setChatPickerIssue(null);
                    if (issue) startChatForProject(project, issue);
                  }}
                  className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent"
                >
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{project.title}</div>
                    {project.workspaceRoot ? (
                      <div className="truncate text-2xs text-muted-foreground">
                        {project.workspaceRoot}
                      </div>
                    ) : null}
                  </div>
                  {`${project.environmentId}:${project.id}` === lastUsedKey ? (
                    <Badge size="sm" variant="secondary">
                      {gt`Recent`}
                    </Badge>
                  ) : null}
                </button>
              ))}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
