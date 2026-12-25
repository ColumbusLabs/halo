import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { LinearMenu, useLinearError, usePriorities } from "./LinearControls.halo";
import type {
  LinearClient,
  LinearDetail,
  LinearFilters,
  LinearIssue,
  LinearWorkspace,
} from "./linearApi.halo";

const LINEAR_NAME = "Linear";
type Props = {
  api: LinearClient;
  workspace: LinearWorkspace | undefined;
  workspaceError: string;
  filters: LinearFilters;
  issue: LinearIssue | "new";
  onMutated?: () => void;
  onClose: () => void;
};
type Comments = Awaited<ReturnType<LinearClient["comments"]>>;

export function LinearIssueSheet(props: Props) {
  const gt = useGT();
  const describe = useLinearError();
  const { issue, workspace, workspaceError } = props;
  const linear = props.api;
  const [data, setData] = useState<{ detail: LinearDetail; comments: Comments }>();
  const [failed, setFailed] = useState("");
  const report = useEffectEvent((error: unknown) => setFailed(describe(error)));
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read fresh fields for editing, independent of the list snapshot.
  useEffect(() => {
    if (issue === "new") return;
    let current = true;
    const loadIssue = linear.detailWithComments
      ? linear.detailWithComments(issue.id)
      : Promise.all([linear.detail(issue.id), linear.comments(issue.id)]).then(
          ([detail, comments]) => ({ detail, comments }),
        );
    void loadIssue.then(
      ({ detail, comments }) => {
        if (current) setData({ detail, comments });
      },
      (error) => {
        if (current) report(error);
      },
    );
    return () => {
      current = false;
    };
  }, [issue, linear]);
  return (
    <Sheet
      title={issue === "new" ? gt`New issue` : issue.identifier}
      onClose={props.onClose}
      dismissDisabled={busy}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-4 pb-12"
      >
        {workspace && (issue === "new" || data) ? (
          <IssueForm
            {...props}
            workspace={workspace}
            detail={data?.detail}
            initialComments={data?.comments}
            busy={busy}
            setBusy={setBusy}
          />
        ) : failed || (!workspace && workspaceError) ? (
          <>
            <Text className="text-danger-foreground">{failed || workspaceError}</Text>
            <Button
              label={gt`Close`}
              onPress={() => {
                setFailed("");
                props.onClose();
              }}
            />
          </>
        ) : (
          <AppActivityIndicator colorClassName="accent-icon" />
        )}
      </ScrollView>
    </Sheet>
  );
}

function IssueForm({
  api,
  workspace,
  filters,
  onMutated,
  onClose,
  detail,
  initialComments,
  busy,
  setBusy,
}: Omit<Props, "workspace" | "workspaceError"> & {
  workspace: LinearWorkspace;
  detail: LinearDetail | undefined;
  initialComments: Comments | undefined;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const gt = useGT();
  const priorities = usePriorities();
  const describe = useLinearError();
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
  const lock = useRef(false);
  const run = async (work: () => Promise<unknown>, close = false, mutated = true) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
      if (mutated) onMutated?.();
      if (close) onClose();
    } catch (e) {
      setError(describe(e));
    }
    lock.current = false;
    setBusy(false);
  };
  const states = useMemo(
    () =>
      workspace.states.filter((s) => s.team.id === team).sort((a, b) => a.position - b.position),
    [workspace.states, team],
  );
  const projects = useMemo(
    () => workspace.projects.filter((p) => p.teams.nodes.some((t) => t.id === team)),
    [workspace.projects, team],
  );
  const availableLabels = useMemo(
    () => workspace.labels.filter((l) => !l.team || l.team.id === team),
    [workspace.labels, team],
  );
  const dateValid =
    !dueDate ||
    (/^\d{4}-\d{2}-\d{2}$/.test(dueDate) &&
      Number.isFinite(Date.parse(dueDate)) &&
      new Date(dueDate).toISOString().slice(0, 10) === dueDate);
  const fields = {
    ...(!detail || title !== detail.title ? { title: title.trim() } : {}),
    ...(!detail || description !== (detail.description ?? "") ? { description } : {}),
    ...(!detail || priority !== String(detail.priority) ? { priority: Number(priority) } : {}),
    ...(status && status !== detail?.state.id ? { stateId: status } : {}),
    ...(project !== (detail?.project?.id ?? "") ? { projectId: project || null } : {}),
    ...(assignee !== (detail?.assignee?.id ?? "") ? { assigneeId: assignee || null } : {}),
    ...(dueDate !== (detail?.dueDate ?? "") ? { dueDate: dueDate || null } : {}),
    ...(labels !== detail?.labelIds ? { labelIds: labels } : {}),
  };
  const lifecycle = (action: "archive" | "restore" | "trash", label: string) => {
    if (!detail) return;
    Dialog.confirm({
      title: [label, detail.identifier].join(" "),
      message: detail.title,
      confirmText: label,
      destructive: action !== "restore",
      onConfirm: () => void run(() => api.lifecycle(detail.id, action), true),
    });
  };
  const archived = Boolean(detail?.archivedAt);
  return (
    <>
      <TextInput
        editable={!busy && !archived}
        accessibilityLabel={gt`Issue title`}
        placeholder={gt`Issue title`}
        placeholderTextColorClassName="accent-foreground-muted"
        value={title}
        onChangeText={setTitle}
        multiline
        className="text-xl font-t3-semibold text-foreground"
      />
      <TextInput
        editable={!busy && !archived}
        accessibilityLabel={gt`Issue description`}
        placeholder={gt`Write in Markdown…`}
        placeholderTextColorClassName="accent-foreground-muted"
        value={description}
        onChangeText={setDescription}
        multiline
        className="min-h-28 rounded-xl bg-grouped-card p-3 text-base text-foreground"
      />
      <View className="flex-row flex-wrap gap-2" pointerEvents={busy || archived ? "none" : "auto"}>
        {detail ? (
          <Chip label={detail.team.name} />
        ) : (
          <LinearMenu
            title={gt`Team`}
            choices={workspace.teams}
            value={team}
            onChange={(id) => {
              if (id === team) return;
              setTeam(id);
              setProject("");
              setStatus("");
              setLabels([]);
            }}
          />
        )}
        <LinearMenu title={gt`Status`} choices={states} value={status} onChange={setStatus} />
        <LinearMenu
          title={gt`Priority`}
          choices={priorities}
          value={priority}
          onChange={setPriority}
        />
        <LinearMenu
          title={gt`Project`}
          empty={gt`No project`}
          choices={projects}
          value={project}
          onChange={setProject}
        />
        <LinearMenu
          title={gt`Assignee`}
          empty={gt`Unassigned`}
          choices={workspace.users}
          value={assignee}
          onChange={setAssignee}
        />
        {availableLabels.length ? (
          <LinearMenu
            title={gt`Labels`}
            choices={availableLabels.filter((l) => !labels.includes(l.id))}
            value=""
            onChange={(id) => setLabels([...labels, id])}
          />
        ) : null}
        {availableLabels
          .filter((l) => labels.includes(l.id))
          .map((l) => (
            <Chip
              key={l.id}
              label={l.name}
              trailingIcon="xmark"
              selected
              onPress={() => setLabels(labels.filter((id) => id !== l.id))}
            />
          ))}
      </View>
      <TextInput
        accessibilityLabel={gt`Due date`}
        placeholder={gt`Due date (YYYY-MM-DD)`}
        placeholderTextColorClassName="accent-foreground-muted"
        editable={!busy && !archived}
        value={dueDate}
        onChangeText={setDueDate}
        className="rounded-xl bg-grouped-card p-3 text-base text-foreground"
      />
      {!dateValid ? <Text className="text-danger-foreground">{gt`Use YYYY-MM-DD.`}</Text> : null}
      {error ? <Text className="text-danger-foreground">{error}</Text> : null}
      {!archived ? (
        <Button
          fullWidth
          tone="contrast"
          label={detail ? gt`Save changes` : gt`Create issue`}
          loading={busy}
          disabled={!title.trim() || !team || !dateValid || !Object.keys(fields).length}
          onPress={() =>
            void run(
              () => (detail ? api.update(detail, fields) : api.create({ teamId: team, ...fields })),
              true,
            )
          }
        />
      ) : null}
      {detail && comments ? (
        <>
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              label={gt`Open in Linear`}
              onPress={() => {
                if (detail.url.startsWith("https://linear.app/")) void Linking.openURL(detail.url);
              }}
            />
            {archived ? (
              <Button
                size="compact"
                disabled={busy}
                label={gt`Restore`}
                onPress={() => lifecycle("restore", gt`Restore`)}
              />
            ) : (
              <Button
                size="compact"
                disabled={busy}
                label={gt`Archive`}
                onPress={() => lifecycle("archive", gt`Archive`)}
              />
            )}
            <Button
              size="compact"
              disabled={busy}
              tone="danger"
              label={gt`Move to trash`}
              onPress={() => lifecycle("trash", gt`Move to trash`)}
            />
          </View>
          <Text className="font-t3-semibold text-base text-foreground">{gt`Comments`}</Text>
          {!archived ? (
            <>
              <TextInput
                editable={!busy}
                multiline
                accessibilityLabel={gt`Add comment`}
                placeholder={gt`Add comment`}
                placeholderTextColorClassName="accent-foreground-muted"
                className="rounded-xl bg-grouped-card p-3 text-base text-foreground"
                value={comment}
                onChangeText={setComment}
              />
              <Button
                size="compact"
                disabled={busy || !comment.trim()}
                label={gt`Post comment`}
                onPress={() =>
                  void run(async () => {
                    const created = await api.comment(detail.id, comment.trim());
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
                  })
                }
              />
            </>
          ) : null}
          {comments.nodes.map((c) => (
            <View key={c.id} className="gap-1 border-t border-border-subtle pt-3">
              <Text className="text-xs text-foreground-muted">
                {c.user?.name ?? LINEAR_NAME} · <RelativeTime timestamp={c.createdAt} />
              </Text>
              <Text selectable className="text-base text-foreground">
                {c.body}
              </Text>
            </View>
          ))}
          {comments.pageInfo.hasNextPage ? (
            <Button
              disabled={busy}
              label={gt`Load more`}
              onPress={() =>
                void run(
                  async () => {
                    const next = await api.comments(detail.id, comments.pageInfo.endCursor);
                    setComments({ ...next, nodes: [...comments.nodes, ...next.nodes] });
                  },
                  false,
                  false,
                )
              }
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
