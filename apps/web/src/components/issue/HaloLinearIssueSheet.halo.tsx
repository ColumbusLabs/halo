import { useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FolderIcon,
  MessageSquarePlusIcon,
  SendHorizontalIcon,
  TagIcon,
  Trash2Icon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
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
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  LinearFailure,
  type LinearChoice,
  type LinearClient,
  type LinearDetail,
  type LinearFilters,
  type LinearIssue,
  type LinearWorkspace,
} from "./haloLinearApi.halo";

const LINEAR_NAME = "Linear";

export function useHaloLinearError() {
  const gt = useGT();
  return (error: unknown): string => {
    if (error instanceof LinearFailure) {
      switch (error.reason) {
        case "disconnected":
          return gt`Linear is not connected on this server.`;
        case "access":
          return gt`Linear rejected the saved API key. Reconnect in Issues or Settings.`;
        case "rate":
          return gt`Linear rate limit reached. Try again in a moment.`;
        case "conflict":
          return gt`This issue changed in Linear since you opened it. Reopen to review the latest version.`;
        case "request":
          return gt`Couldn’t reach Linear right now. Try again.`;
      }
    }
    return gt`Couldn’t complete the Linear request.`;
  };
}

export function useHaloLinearPriorities(): ReadonlyArray<LinearChoice> {
  const gt = useGT();
  return [
    { id: "0", name: gt`No priority` },
    { id: "1", name: gt`Urgent` },
    { id: "2", name: gt`High` },
    { id: "3", name: gt`Medium` },
    { id: "4", name: gt`Low` },
  ];
}

export function HaloLinearMenu({
  title,
  value,
  choices,
  empty,
  disabled = false,
  loading = false,
  nameWhenEmpty = false,
  leading,
  onChange,
}: {
  readonly title: string;
  readonly value: string;
  readonly choices: ReadonlyArray<LinearChoice & { readonly color?: string }>;
  readonly empty?: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  /** Filters sit in a row, so an unset one shows its title rather than the same "All" as the rest. */
  readonly nameWhenEmpty?: boolean;
  readonly leading?: React.ReactNode;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const current = choices.find((choice) => choice.id === value);
  const label = current?.name ?? empty ?? title;
  const active = Boolean(current) && (empty !== undefined || value !== "");
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        render={
          <Button size="xs" variant={active ? "secondary" : "outline"} className="max-w-44" />
        }
        aria-label={`${title}: ${label}`}
      >
        {current?.color ? (
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: current.color }}
          />
        ) : (
          leading
        )}
        <span className="truncate font-normal">{current || !nameWhenEmpty ? label : title}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start" className="max-h-72 overflow-y-auto">
        {empty !== undefined ? (
          <MenuItem onClick={() => onChange("")}>
            <span className="min-w-0 flex-1 truncate">{empty}</span>
            {value === "" ? <CheckIcon className="size-3.5 shrink-0" aria-hidden /> : null}
          </MenuItem>
        ) : null}
        {choices.map((choice) => (
          <MenuItem key={choice.id} onClick={() => onChange(choice.id)}>
            {choice.color ? (
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: choice.color }}
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate">{choice.name}</span>
            {choice.id === value ? <CheckIcon className="size-3.5 shrink-0" aria-hidden /> : null}
          </MenuItem>
        ))}
        {loading ? <MenuItem disabled>{gt`Loading…`}</MenuItem> : null}
      </MenuPopup>
    </Menu>
  );
}

type Comments = Awaited<ReturnType<LinearClient["comments"]>>;

interface SavedIssueFields {
  readonly title?: string;
  readonly description?: string;
  readonly priority?: number;
  readonly stateId?: string;
  readonly projectId?: string | null;
  readonly assigneeId?: string | null;
  readonly dueDate?: string | null;
  readonly labelIds?: readonly string[];
}

function sameLabelSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].toSorted();
  const b = [...right].toSorted();
  return a.every((value, index) => value === b[index]);
}

function applySavedIssueFields(
  base: LinearDetail,
  saved: SavedIssueFields,
  workspace: LinearWorkspace,
): LinearDetail {
  const nextState =
    saved.stateId !== undefined
      ? (workspace.states.find((state) => state.id === saved.stateId) ?? base.state)
      : base.state;
  const nextProject =
    "projectId" in saved
      ? saved.projectId === null
        ? null
        : (() => {
            const found = workspace.projects.find((project) => project.id === saved.projectId);
            return found ? { id: found.id, name: found.name } : base.project;
          })()
      : base.project;
  const nextAssignee =
    "assigneeId" in saved
      ? saved.assigneeId === null
        ? null
        : (workspace.users.find((user) => user.id === saved.assigneeId) ?? base.assignee)
      : base.assignee;
  return {
    ...base,
    title: saved.title ?? base.title,
    description: saved.description !== undefined ? saved.description : base.description,
    priority: saved.priority ?? base.priority,
    state: nextState,
    project: nextProject,
    assignee: nextAssignee,
    dueDate: "dueDate" in saved ? (saved.dueDate ?? null) : base.dueDate,
    labelIds: saved.labelIds !== undefined ? [...saved.labelIds] : base.labelIds,
  };
}

function matchesExpectedIssueFields(actual: LinearDetail, expected: LinearDetail): boolean {
  return (
    actual.title === expected.title &&
    (actual.description ?? "") === (expected.description ?? "") &&
    actual.state.id === expected.state.id &&
    (actual.project?.id ?? null) === (expected.project?.id ?? null) &&
    actual.priority === expected.priority &&
    (actual.assignee?.id ?? null) === (expected.assignee?.id ?? null) &&
    (actual.dueDate ?? null) === (expected.dueDate ?? null) &&
    (actual.archivedAt ?? null) === (expected.archivedAt ?? null) &&
    sameLabelSet(actual.labelIds, expected.labelIds)
  );
}

export interface HaloLinearIssueSheetProps {
  readonly api: LinearClient;
  readonly workspace: LinearWorkspace | null;
  readonly workspaceError?: string;
  readonly filters: LinearFilters;
  readonly issue: LinearIssue | "new";
  readonly presentation?: "inline" | "dialog";
  readonly onStartChat?: (issue: LinearIssue | LinearDetail) => void;
  readonly onSaved?: (saved?: LinearDetail) => void;
  readonly onCommented?: (issueId: string, createdAt?: string) => void;
  readonly onClose: () => void;
}

export function HaloLinearIssueSheet(props: HaloLinearIssueSheetProps) {
  const gt = useGT();
  const describe = useHaloLinearError();
  const { issue, presentation = "inline", workspace, workspaceError } = props;
  const linear = props.api;
  const targetIssueId = issue === "new" ? null : issue.id;
  const [loaded, setLoaded] = useState<{
    readonly issueId: string;
    readonly api: LinearClient;
    readonly detail: LinearDetail;
    readonly comments: Comments;
  } | null>(null);
  const [failure, setFailure] = useState<{
    readonly issueId: string;
    readonly api: LinearClient;
    readonly message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const report = useEffectEvent((issueId: string, targetApi: LinearClient, error: unknown) => {
    setFailure({ issueId, api: targetApi, message: describe(error) });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read fresh fields for editing, independent of the list snapshot.
  useEffect(() => {
    if (!targetIssueId) return;
    let current = true;
    const loadIssue = linear.detailWithComments
      ? linear.detailWithComments(targetIssueId)
      : Promise.all([linear.detail(targetIssueId), linear.comments(targetIssueId)]).then(
          ([detail, comments]) => ({ detail, comments }),
        );
    void loadIssue.then(
      ({ detail, comments }) => {
        if (current) {
          setFailure(null);
          setLoaded({ issueId: targetIssueId, api: linear, detail, comments });
        }
      },
      (error) => {
        if (current) report(targetIssueId, linear, error);
      },
    );
    return () => {
      current = false;
    };
  }, [targetIssueId, linear]);

  const data =
    targetIssueId !== null && loaded?.issueId === targetIssueId && loaded.api === linear
      ? { detail: loaded.detail, comments: loaded.comments }
      : null;
  const failed =
    targetIssueId !== null && failure?.issueId === targetIssueId && failure.api === linear
      ? failure.message
      : "";

  const rebaseSavedDetail = (nextDetail: LinearDetail) => {
    setLoaded((current) =>
      current && current.issueId === nextDetail.id && current.api === linear
        ? { ...current, detail: nextDetail }
        : current,
    );
  };

  const titleText = issue === "new" ? gt`New Linear issue` : issue.identifier;

  const header = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        {issue !== "new" ? (
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: data?.detail.state.color ?? issue.state.color }}
          />
        ) : null}
        <h2 className="truncate font-mono text-xs font-semibold text-foreground">{titleText}</h2>
        {data?.detail.archivedAt ? (
          <Badge size="sm" variant="secondary">
            {gt`Archived`}
          </Badge>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {issue !== "new" && props.onStartChat ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => props.onStartChat?.(data?.detail ?? issue)}
          >
            <MessageSquarePlusIcon className="size-3.5" aria-hidden />
            {gt`Start chat`}
          </Button>
        ) : null}
        {data?.detail.url.startsWith("https://linear.app/") ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Open in Linear`}
            onClick={() => void ensureLocalApi().shell.openExternal(data.detail.url)}
          >
            <ExternalLinkIcon className="size-3.5" aria-hidden />
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Close`}
          disabled={busy}
          onClick={props.onClose}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  );

  const body = (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-4 p-5">
        {workspace && (issue === "new" || data) ? (
          <IssueForm
            key={issue === "new" ? "new" : issue.id}
            {...props}
            workspace={workspace}
            detail={data?.detail}
            initialComments={data?.comments}
            busy={busy}
            setBusy={setBusy}
            onDetailRebased={rebaseSavedDetail}
          />
        ) : failed || (!workspace && workspaceError) ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-destructive-foreground">{failed || workspaceError}</p>
            <Button size="sm" variant="outline" onClick={props.onClose}>
              {gt`Close`}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Spinner className="size-4" />
          </div>
        )}
      </div>
    </ScrollArea>
  );

  if (presentation === "dialog") {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) props.onClose();
        }}
      >
        <DialogPopup
          className="flex max-h-[85dvh] max-w-2xl flex-col overflow-hidden"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{titleText}</DialogTitle>
          {header}
          {body}
        </DialogPopup>
      </Dialog>
    );
  }

  return (
    <aside
      aria-label={titleText}
      className="flex h-full min-h-0 w-full flex-col border-l border-border/60 bg-background md:w-[32rem] lg:w-[36rem]"
    >
      {header}
      {body}
    </aside>
  );
}

function IssueForm({
  api,
  workspace,
  filters,
  onClose,
  onSaved,
  onCommented,
  detail,
  initialComments,
  busy,
  setBusy,
  onDetailRebased,
}: Omit<HaloLinearIssueSheetProps, "workspace" | "workspaceError"> & {
  readonly workspace: LinearWorkspace;
  readonly detail: LinearDetail | undefined;
  readonly initialComments: Comments | undefined;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onDetailRebased: (detail: LinearDetail) => void;
}) {
  const gt = useGT();
  const resolveNow = useMessages();
  const priorities = useHaloLinearPriorities();
  const describe = useHaloLinearError();
  const selectedProject = workspace.projects.find((p) => p.id === filters.project);
  const selectedState = workspace.states.find((s) => s.id === filters.status);
  const defaultTeam =
    workspace.teams.find((t) => t.id === filters.team) ??
    selectedState?.team ??
    selectedProject?.teams.nodes[0] ??
    workspace.teams[0];

  const [team, setTeam] = useState(detail?.team.id ?? defaultTeam?.id ?? "");
  const [title, setTitle] = useState(detail?.title ?? "");
  const [description, setDescription] = useState(detail?.description ?? "");
  const [status, setStatus] = useState(detail?.state.id ?? selectedState?.id ?? "");
  const [project, setProject] = useState(
    detail
      ? (detail.project?.id ?? "")
      : selectedProject?.teams.nodes.some((t) => t.id === team)
        ? selectedProject.id
        : "",
  );
  const [assignee, setAssignee] = useState(
    detail ? (detail.assignee?.id ?? "") : filters.assignee === "none" ? "" : filters.assignee,
  );
  const [priority, setPriority] = useState(String(detail?.priority ?? (filters.priority || "0")));
  const [labels, setLabels] = useState<readonly string[]>(
    detail?.labelIds ?? (filters.label ? [filters.label] : []),
  );
  const [dueDate, setDueDate] = useState(detail?.dueDate ?? "");
  const [comments, setComments] = useState(initialComments);
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [confirmAction, setConfirmAction] = useState<{
    readonly action: "archive" | "restore" | "trash";
    readonly label: string;
  } | null>(null);
  const lock = useRef(false);

  const run = async (
    work: () => Promise<LinearDetail | undefined | void>,
    closeAfter = false,
    notifySaved = true,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const savedDetail = await work();
      if (savedDetail) {
        onDetailRebased(savedDetail);
        if (notifySaved) onSaved?.(savedDetail);
      } else if (notifySaved) {
        onSaved?.();
      }
      if (closeAfter) onClose();
    } catch (e) {
      setError(describe(e));
    }
    lock.current = false;
    setBusy(false);
  };

  const submitComment = () => {
    if (!detail) return;
    const trimmed = comment.trim();
    if (!trimmed) return;
    void run(
      async () => {
        const created = await api.comment(detail.id, trimmed);
        setComment("");
        if (created && comments && !comments.pageInfo.hasNextPage) {
          setComments({
            ...comments,
            nodes: comments.nodes.some((item) => item.id === created.id)
              ? comments.nodes
              : [...comments.nodes, created],
          });
        } else {
          setComments(await api.comments(detail.id));
        }
        if (onCommented) {
          onCommented(detail.id, created?.createdAt);
        } else {
          onSaved?.();
        }
      },
      false,
      false,
    );
  };

  const states = workspace.states
    .filter((s) => s.team.id === team)
    .toSorted((a, b) => a.position - b.position);
  const projects = workspace.projects.filter((p) => p.teams.nodes.some((t) => t.id === team));
  const availableLabels = workspace.labels.filter((l) => !l.team || l.team.id === team);

  const dateValid =
    !dueDate ||
    (/^\d{4}-\d{2}-\d{2}$/.test(dueDate) &&
      Number.isFinite(Date.parse(dueDate)) &&
      new Date(dueDate).toISOString().slice(0, 10) === dueDate);

  const labelsChanged =
    detail === undefined ? labels.length > 0 : !sameLabelSet(labels, detail.labelIds);

  const fields: SavedIssueFields = {
    ...(!detail || title.trim() !== detail.title ? { title: title.trim() } : {}),
    ...(!detail || description !== (detail.description ?? "") ? { description } : {}),
    ...(!detail || priority !== String(detail.priority) ? { priority: Number(priority) } : {}),
    ...(status && status !== detail?.state.id ? { stateId: status } : {}),
    ...(project !== (detail?.project?.id ?? "") ? { projectId: project || null } : {}),
    ...(assignee !== (detail?.assignee?.id ?? "") ? { assigneeId: assignee || null } : {}),
    ...(dueDate !== (detail?.dueDate ?? "") ? { dueDate: dueDate || null } : {}),
    ...(labelsChanged ? { labelIds: labels } : {}),
  };

  const archived = Boolean(detail?.archivedAt);
  const canSave =
    !archived &&
    Boolean(title.trim()) &&
    Boolean(team) &&
    dateValid &&
    Object.keys(fields).length > 0;

  return (
    <>
      <div className="flex flex-col gap-3">
        <input
          type="text"
          disabled={busy || archived}
          aria-label={gt`Issue title`}
          placeholder={gt`Issue title`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className="h-10 w-full rounded-lg border border-input bg-background px-3 text-base font-semibold text-foreground shadow-xs/5 outline-none transition-shadow placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/24 disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32"
        />
        <Textarea
          disabled={busy || archived}
          aria-label={gt`Issue description`}
          placeholder={gt`Write a description in Markdown…`}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={6}
          className="min-h-32 resize-y"
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {detail ? (
          <Badge variant="outline" size="control">
            <span className="font-normal">{detail.team.name}</span>
          </Badge>
        ) : (
          <HaloLinearMenu
            title={gt`Team`}
            choices={workspace.teams}
            value={team}
            disabled={busy}
            onChange={(id) => {
              if (id === team) return;
              setTeam(id);
              setProject("");
              setStatus("");
              setLabels([]);
            }}
          />
        )}
        <HaloLinearMenu
          title={gt`Status`}
          choices={states}
          value={status}
          disabled={busy || archived}
          onChange={setStatus}
        />
        <HaloLinearMenu
          title={gt`Priority`}
          choices={priorities}
          value={priority}
          disabled={busy || archived}
          onChange={setPriority}
        />
        <HaloLinearMenu
          title={gt`Project`}
          empty={gt`No project`}
          choices={projects}
          value={project}
          disabled={busy || archived}
          leading={<FolderIcon className="size-3 shrink-0 opacity-60" aria-hidden />}
          onChange={setProject}
        />
        <HaloLinearMenu
          title={gt`Assignee`}
          empty={gt`Unassigned`}
          choices={workspace.users}
          value={assignee}
          disabled={busy || archived}
          leading={<UserIcon className="size-3 shrink-0 opacity-60" aria-hidden />}
          onChange={setAssignee}
        />
        {availableLabels.length > 0 ? (
          <HaloLinearMenu
            title={gt`Labels`}
            choices={availableLabels.filter((l) => !labels.includes(l.id))}
            value=""
            disabled={busy || archived}
            leading={<TagIcon className="size-3 shrink-0 opacity-60" aria-hidden />}
            onChange={(id) => {
              if (id && !labels.includes(id)) setLabels([...labels, id]);
            }}
          />
        ) : null}
        {availableLabels
          .filter((l) => labels.includes(l.id))
          .map((l) => (
            <Badge key={l.id} variant="secondary" size="control">
              <span className="font-normal">{l.name}</span>
              {!archived ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={gt`Remove ${{ label: l.name }}`}
                  onClick={() => setLabels(labels.filter((id) => id !== l.id))}
                  className="rounded-sm opacity-70 hover:opacity-100"
                >
                  <XIcon className="size-3" aria-hidden />
                </button>
              ) : null}
            </Badge>
          ))}
      </div>

      <div className="flex items-center gap-2">
        <InputGroup className="max-w-52 flex-1">
          <InputGroupAddon align="inline-start">
            <CalendarIcon className="size-3.5 text-muted-foreground" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            size="compact"
            font="mono"
            aria-label={gt`Due date`}
            placeholder={gt`Due date (YYYY-MM-DD)`}
            disabled={busy || archived}
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
          />
        </InputGroup>
        {!archived ? (
          <Button
            size="sm"
            disabled={busy || !canSave}
            onClick={() =>
              void run(async () => {
                if (!detail) {
                  await api.create({ teamId: team, ...fields });
                  return undefined;
                }
                const savedFields = fields;
                const updated = await api.update(detail, savedFields);
                const expectedDetail = applySavedIssueFields(detail, savedFields, workspace);
                // Rebase only to server state that matches our exact saved fields: if another
                // client modified the issue concurrently, keep our pre-save updatedAt so we
                // never clobber their change or mask a real conflict on the next save.
                const refreshed = updated ?? (await api.detail(detail.id).catch(() => null));
                return refreshed && matchesExpectedIssueFields(refreshed, expectedDetail)
                  ? refreshed
                  : expectedDetail;
              }, detail === undefined)
            }
          >
            {busy ? <Spinner className="size-3.5" /> : null}
            {detail ? gt`Save changes` : gt`Create issue`}
          </Button>
        ) : null}
      </div>

      {!dateValid ? (
        <p className="text-xs text-destructive-foreground">{gt`Use YYYY-MM-DD.`}</p>
      ) : null}
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}

      {detail && comments ? (
        <div className="mt-2 flex flex-col gap-4 border-t border-border/60 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            {archived ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmAction({ action: "restore", label: gt`Restore` })}
              >
                <ArchiveRestoreIcon className="size-3.5" aria-hidden />
                {gt`Restore`}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmAction({ action: "archive", label: gt`Archive` })}
              >
                <ArchiveIcon className="size-3.5" aria-hidden />
                {gt`Archive`}
              </Button>
            )}
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => setConfirmAction({ action: "trash", label: gt`Move to trash` })}
            >
              <Trash2Icon className="size-3.5" aria-hidden />
              {gt`Move to trash`}
            </Button>
          </div>

          <div className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {gt`Comments`}
              {comments.nodes.length > 0 ? ` (${comments.nodes.length})` : ""}
            </h3>

            {!archived ? (
              <div className="flex flex-col gap-2">
                <Textarea
                  disabled={busy}
                  rows={3}
                  aria-label={gt`Add comment`}
                  placeholder={gt`Write a comment…`}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      (event.metaKey || event.ctrlKey) &&
                      event.key === "Enter" &&
                      comment.trim()
                    ) {
                      event.preventDefault();
                      submitComment();
                    }
                  }}
                  className="min-h-20 resize-y"
                />
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={busy || !comment.trim()}
                    onClick={submitComment}
                  >
                    <SendHorizontalIcon className="size-3.5" aria-hidden />
                    {gt`Post comment`}
                  </Button>
                </div>
              </div>
            ) : null}

            {comments.nodes.length === 0 ? (
              <p className="text-xs text-muted-foreground">{gt`No comments yet.`}</p>
            ) : (
              <div className="flex flex-col divide-y divide-border/50">
                {comments.nodes.map((c) => (
                  <div key={c.id} className="flex flex-col gap-1 py-3 first:pt-1">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {c.user?.name ?? LINEAR_NAME}
                      </span>
                      <span>·</span>
                      <span>{formatRelativeTimeLabel(c.createdAt, resolveNow)}</span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
                      {c.body}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {comments.pageInfo.hasNextPage ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(
                    async () => {
                      const next = await api.comments(detail.id, comments.pageInfo.endCursor);
                      setComments({ ...next, nodes: [...comments.nodes, ...next.nodes] });
                    },
                    false,
                    false,
                  )
                }
              >
                {gt`Load more comments`}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction && detail ? `${confirmAction.label} ${detail.identifier}` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>{detail?.title}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant={confirmAction?.action === "restore" ? "default" : "destructive"}
              disabled={busy}
              onClick={() => {
                if (!confirmAction || !detail) return;
                const action = confirmAction.action;
                setConfirmAction(null);
                void run(() => api.lifecycle(detail.id, action), true);
              }}
            >
              {confirmAction?.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
