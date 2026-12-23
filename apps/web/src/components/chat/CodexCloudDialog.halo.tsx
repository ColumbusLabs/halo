import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  cloudDestination,
  codexCloudSendKey,
  createCodexCloudEnvironmentAtoms,
  isCodexCloudProvider,
} from "@t3tools/client-runtime/state/codexCloud";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  CODEX_CLOUD_OPTION_LIMIT,
  CODEX_CLOUD_PROMPT_LIMIT,
  codexCloudImageError,
  type CodexCloudAvailability,
  type CodexCloudTarget,
  type CodexCloudSession,
  type CodexCloudSummary,
} from "@t3tools/contracts/codexCloud.halo";
import {
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type ChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  CloudIcon,
  HistoryIcon,
  ImageIcon,
  PlusIcon,
  SendIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { create } from "zustand";

import type { ComposerImageAttachment } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  readAttachmentUpload,
  releaseAttachmentUpload,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "~/lib/attachmentUploadQueue";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { randomUUID } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import {
  readEnvironment,
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import type { CloudRequest } from "./CodexCloudLauncher.halo";
import { normalizeComposerImageFileMimeType } from "./composerAttachmentFiles";

const cloud = createCodexCloudEnvironmentAtoms(connectionAtomRuntime);
const quiet = { reportFailure: false };

type Page = "new" | "history" | "archived" | { id: string };
type Navigation = { environmentId: EnvironmentId; navigate: (page: Page) => void };

function Picker<Id extends string>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { value: Id; label: string }[];
  value: Id | null;
  onChange: (id: Id) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      <Select
        items={items}
        value={value}
        onValueChange={(id) => {
          if (id) onChange(id);
        }}
      >
        <SelectTrigger aria-label={label} size="sm">
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectPopup>
          {items.map((item) => (
            <SelectItem value={item.value} key={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export default function CodexCloudDialog({
  request,
  onClose,
}: {
  request: CloudRequest;
  onClose: () => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const [selected, setSelected] = useState(
    request.project?.environmentId ?? primary ?? environments[0]?.environmentId,
  );
  const machine =
    environments.find((env) => env.environmentId === selected) ??
    environments.find((env) => env.environmentId === primary) ??
    environments[0];
  const [view, setView] = useState<{ page: Page; environmentId?: EnvironmentId }>({
    page: request.newChat ? "new" : "history",
  });
  const page =
    view.environmentId && view.environmentId !== machine?.environmentId ? "history" : view.page;
  // A send can finish after the user has moved to another machine or conversation.
  const navigate = (next: Page, selectedId?: EnvironmentId) => {
    const environmentId = selectedId ?? machine?.environmentId;
    setView((current) =>
      current === view && environmentId ? { page: next, environmentId } : current,
    );
  };
  const projectId =
    request.project && request.project.environmentId === machine?.environmentId
      ? request.project.projectId
      : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CloudIcon aria-hidden className="size-5" />
              {gt`Codex Cloud`}
            </span>
          </DialogTitle>
          <DialogDescription>
            {machine?.serverConfig?.haloCodexCloudImages
              ? gt`Codex Cloud receives your message and any images you attach here. Your local draft and branch stay here.`
              : gt`Runs in Codex Cloud. Your local files, unsent draft and branch stay here.`}
          </DialogDescription>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-36 flex-1">
              <Picker
                label={gt`Machine`}
                value={machine?.environmentId ?? null}
                items={environments.map((env) => ({ value: env.environmentId, label: env.label }))}
                onChange={(id) => {
                  setSelected(id);
                  navigate("history", id);
                }}
              />
            </div>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={page === "history" || page === "archived"}
              onClick={() => navigate("history")}
            >
              <HistoryIcon />
              {gt`History`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-pressed={page === "new"}
              onClick={() => navigate("new")}
            >
              <PlusIcon />
              {gt`New chat`}
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>
          {!machine || machine.connection.phase !== "connected" ? (
            <p role="status">{gt`Connect to the machine to use Codex Cloud.`}</p>
          ) : !machine.serverConfig ? (
            <p role="status">{gt`Loading…`}</p>
          ) : !machine.serverConfig.haloCodexCloud ? (
            <p role="status">{gt`This server does not support Codex Cloud.`}</p>
          ) : page === "new" ? (
            <NewChat
              key={machine.environmentId}
              environmentId={machine.environmentId}
              projectId={projectId}
              initialProviderInstanceId={
                request.project?.environmentId === machine.environmentId
                  ? (request.providerInstanceId ?? null)
                  : null
              }
              initialPrompt={
                request.project?.environmentId === machine.environmentId
                  ? request.initialPrompt
                  : undefined
              }
              onDraftSent={
                request.project?.environmentId === machine.environmentId
                  ? request.onSent
                  : undefined
              }
              config={machine.serverConfig}
              navigate={navigate}
            />
          ) : typeof page === "object" ? (
            <Conversation
              key={JSON.stringify([machine.environmentId, page.id])}
              environmentId={machine.environmentId}
              id={page.id}
            />
          ) : (
            <History
              environmentId={machine.environmentId}
              archived={page === "archived"}
              navigate={navigate}
            />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Status({ session }: { session: CodexCloudSummary }) {
  const gt = useGT();
  const labels = {
    submitting: gt`Sending…`,
    running: gt`Running`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    canceled: gt`Canceled`,
    needsInput: gt`Needs input`,
    uncertain: gt`Status unknown`,
  };
  return <span className="text-xs text-muted-foreground">{labels[session.status]}</span>;
}

function QueryNotice({ error, refresh }: { error: string | null; refresh: () => void }) {
  const gt = useGT();
  return error ? (
    <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
      {error}
      <Button size="sm" variant="outline" onClick={refresh}>{gt`Retry`}</Button>
    </div>
  ) : (
    <p role="status">{gt`Loading…`}</p>
  );
}

function History({ environmentId, archived, navigate }: Navigation & { archived: boolean }) {
  const gt = useGT();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const sessions = useEnvironmentQuery(cloud.list({ environmentId, input: {} }));
  if (!sessions.isSuccess || !sessions.data) return <QueryNotice {...sessions} />;
  const visible = sessions.data.filter((session) => session.archived === archived);
  return (
    <>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{archived ? gt`Archived` : gt`History`}</h3>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => navigate(archived ? "history" : "archived")}
        >
          {archived ? <HistoryIcon /> : <ArchiveIcon />}
          {archived ? gt`Back` : gt`Archived`}
        </Button>
      </div>
      <div className="divide-y">
        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{gt`No cloud sessions here yet.`}</p>
        ) : null}
        {visible.map((session) => (
          <button
            key={session.id}
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => navigate({ id: session.id })}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{session.title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {session.environmentId ?? session.repository} · {session.providerInstanceId}
              </p>
            </div>
            <div className="text-right">
              <Status session={session} />
              <time dateTime={session.updatedAt} className="block text-xs text-muted-foreground">
                {formatDateTimeTimestamp(session.updatedAt, format)}
              </time>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}

function NewChat({
  environmentId,
  projectId,
  initialProviderInstanceId = null,
  initialPrompt,
  onDraftSent,
  config,
  navigate,
}: Navigation & {
  projectId: ProjectId | null;
  initialProviderInstanceId?: ProviderInstanceId | null;
  initialPrompt?: string | undefined;
  onDraftSent?: (() => void) | undefined;
  config: EnvironmentServerConfig;
}) {
  const gt = useGT();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId && !project.archivedAt && !project.isScratch,
  );
  const instances = useEnvironmentProviders().get(environmentId) ?? [];
  const [pickedProject, setProject] = useState<ProjectId | null>(projectId);
  const [pickedProvider, setProvider] = useState<ProviderInstanceId | null>(
    initialProviderInstanceId,
  );
  const project = projects.find((item) => item.id === pickedProject);
  const providers = instances.filter(
    (item) =>
      isCodexCloudProvider(item) &&
      isManagedDriverAllowed(config.managedPolicy, item.driver) &&
      (!project ||
        resolveProjectProviderInstanceEnabled(config.settings, project.id, item.instanceId)),
  );
  const provider =
    providers.find((item) => item.instanceId === pickedProvider) ??
    (providers.length === 1 ? providers[0] : undefined);
  if (!projects.length) {
    return <p role="status">{gt`Add a project and a Codex CLI provider on this machine first.`}</p>;
  }
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Picker
          label={gt`Project`}
          value={project?.id ?? null}
          items={projects.map((item) => ({ value: item.id, label: item.title }))}
          onChange={(id) => {
            setProject(id);
            setProvider(null);
            navigate("new");
          }}
        />
        {providers.length ? (
          <Picker
            label={gt`Provider`}
            value={provider?.instanceId ?? null}
            items={providers.map((item) => ({
              value: item.instanceId,
              label: item.displayName
                ? `${item.displayName} · ${item.instanceId}`
                : item.instanceId,
            }))}
            onChange={(id) => {
              setProvider(id);
              navigate("new");
            }}
          />
        ) : (
          <p
            role="status"
            className="self-end text-sm text-muted-foreground"
          >{gt`Codex Cloud is unavailable.`}</p>
        )}
      </div>
      {project && provider ? (
        <Destination
          environmentId={environmentId}
          projectId={project.id}
          providerInstanceId={provider.instanceId}
          initialPrompt={initialPrompt}
          onDraftSent={onDraftSent}
          navigate={navigate}
        />
      ) : null}
    </>
  );
}

function Destination({
  environmentId,
  projectId,
  providerInstanceId,
  initialPrompt,
  onDraftSent,
  navigate,
}: Navigation & {
  projectId: ProjectId;
  providerInstanceId: ProviderInstanceId;
  initialPrompt?: string | undefined;
  onDraftSent?: (() => void) | undefined;
}) {
  const gt = useGT();
  const availability = useEnvironmentQuery(
    cloud.availability({ environmentId, input: { projectId, providerInstanceId } }),
  );
  const data = availability.data;
  if (!availability.isSuccess || !data || availability.isPending)
    return <QueryNotice {...availability} />;
  if (!data.available || !data.repository || !data.binding) {
    return (
      <QueryNotice
        error={data.reason ?? gt`Codex Cloud is unavailable.`}
        refresh={availability.refresh}
      />
    );
  }
  return (
    <CloudComposer
      environmentId={environmentId}
      target={{
        type: "new",
        projectId,
        providerInstanceId,
        availability: data,
      }}
      initialPrompt={initialPrompt}
      onDraftSent={onDraftSent}
      onSent={(summary) => navigate({ id: summary.id })}
    />
  );
}

function useFailureMessage() {
  const gt = useGT();
  const resolve = useMessages();
  return (result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>) => {
    if (isAtomCommandInterrupted(result)) return gt`Reconnect to the environment and try again.`;
    const cause = squashAtomCommandFailure(result);
    const detail =
      cause && typeof cause === "object" && "detail" in cause && typeof cause.detail === "string"
        ? cause.detail.trim()
        : null;
    return (
      errorDisplayMessage(cause, resolve)?.trim() || detail || gt`The environment request failed.`
    );
  };
}

function Conversation({ environmentId, id }: { environmentId: EnvironmentId; id: string }) {
  const gt = useGT();
  const failureMessage = useFailureMessage();
  const query = useEnvironmentQuery(cloud.session({ environmentId, input: { id } }));
  const canStop = useAtomValue(cloud.stop.permissionAtom(environmentId));
  const canArchive = useAtomValue(cloud.archive.permissionAtom(environmentId));
  const stop = useAtomCommand(cloud.stop, quiet);
  const archive = useAtomCommand(cloud.archive, quiet);
  const [confirmedTurn, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!query.isSuccess || !query.data) return <QueryNotice {...query} />;
  const session = query.data;
  const confirming = confirmedTurn !== null && confirmedTurn === session.turnId;
  const act = async (action: "stop" | "archive") => {
    if (pending || (action === "stop" && !confirming)) return;
    setConfirming(null);
    setPending(true);
    setError(null);
    const result =
      action === "stop"
        ? await stop({ environmentId, input: { id, turnId: confirmedTurn! } })
        : await archive({ environmentId, input: { id, archived: !session.archived } });
    setPending(false);
    if (result._tag === "Failure") {
      setError(failureMessage(result));
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium">{session.title}</h3>
          <p className="truncate text-xs text-muted-foreground">
            {[
              session.environmentId ?? session.repository,
              session.providerInstanceId,
              session.model,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Status session={session} />
        {session.canStop && session.turnId && canStop ? (
          confirming ? (
            <>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setConfirming(null)}
              >{gt`Cancel`}</Button>
              <Button
                variant="destructive"
                size="xs"
                disabled={pending}
                onClick={() => void act("stop")}
              >{gt`Confirm stop`}</Button>
            </>
          ) : (
            <Button
              variant="destructive-outline"
              size="xs"
              disabled={pending}
              onClick={() => setConfirming(session.turnId ?? null)}
            >
              <SquareIcon />
              {gt`Stop`}
            </Button>
          )
        ) : null}
        {canArchive && session.status !== "running" && session.status !== "submitting" ? (
          <Button
            variant="outline"
            size="xs"
            disabled={pending}
            onClick={() => void act("archive")}
          >
            <ArchiveIcon />
            {session.archived ? gt`Unarchive` : gt`Archive`}
          </Button>
        ) : null}
      </div>
      {confirming && session.canStop && canStop ? (
        <p
          role="alert"
          className="text-sm"
        >{gt`Stopping the CLI may leave the cloud task running. Check Codex before trying again.`}</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Transcript session={session} />
      {session.detail ? (
        <p role="status" className="wrap-anywhere text-sm">
          {session.detail}
        </p>
      ) : null}
      {session.nativeThreadId ? (
        <code className="block select-all break-all text-xs text-muted-foreground">
          {/^[a-zA-Z0-9][a-zA-Z0-9_-]+$/.test(session.nativeThreadId)
            ? `codex resume --cloud ${session.nativeThreadId}`
            : session.nativeThreadId}
        </code>
      ) : null}
      {session.canSend && !session.archived ? (
        <CloudComposer environmentId={environmentId} target={{ type: "existing", id }} />
      ) : null}
    </>
  );
}

function Transcript({ session }: { session: CodexCloudSession }) {
  const gt = useGT();
  return (
    <div
      role="log"
      className="flex max-h-[40dvh] flex-col-reverse overflow-y-auto overscroll-contain"
    >
      <div className="space-y-3 py-1 text-sm whitespace-pre-wrap wrap-anywhere">
        {session.items.map((item) =>
          item.kind === "activity" ? (
            <p key={item.id} className="text-xs text-muted-foreground">
              {item.text}
            </p>
          ) : item.kind === "user" ? (
            <div
              key={item.id}
              aria-label={gt`You`}
              className="ms-auto w-fit max-w-[90%] rounded-2xl bg-muted px-3 py-2"
            >
              {item.imageNames?.length ? (
                <div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                  <ImageIcon className="size-3.5 shrink-0" aria-hidden />
                  {item.imageNames.join(" · ")}
                </div>
              ) : null}
              {item.text}
            </div>
          ) : (
            <div key={item.id} aria-label="Codex">
              {item.text}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

type Draft = {
  text: string;
  images: readonly ComposerImageAttachment[];
  model: string;
  savedEnvironment: string | null;
  retry?: { key: string; commandId: string };
  busy?: boolean;
  error?: string | undefined;
};
const emptyDraft: Draft = { text: "", images: [], model: "", savedEnvironment: null };
// Keep unsent cloud prompts in memory across dialog closes, isolated from local chat drafts.
const useDrafts = create<Record<string, Draft>>(() => ({}));

function releaseImage(image: ComposerImageAttachment) {
  URL.revokeObjectURL(image.previewUrl);
  releaseAttachmentUpload(image.id);
}

async function uploadImages(
  environmentId: EnvironmentId,
  images: readonly ComposerImageAttachment[],
) {
  // A failed send may already have reached Codex. Preserve its upload IDs for deduplication.
  for (const image of images) {
    const upload = readAttachmentUpload(image.id);
    if (upload?.status === "failed") retryAttachmentUpload({ environmentId, image });
    else if (!upload) startAttachmentUpload({ environmentId, image });
  }
  await awaitAttachmentUploads(images.map((image) => image.id));
  const uploaded = getUploadedAttachments({ environmentId, images });
  return uploaded?.every((item): item is ChatImageAttachment => item.type === "image")
    ? uploaded
    : null;
}

function isDraftEmpty(draft: Draft | undefined): boolean {
  return (
    !draft ||
    (!draft.text &&
      !draft.model &&
      draft.savedEnvironment === null &&
      draft.images.length === 0 &&
      !draft.retry &&
      !draft.busy &&
      !draft.error)
  );
}

function CloudComposer({
  environmentId,
  target,
  initialPrompt,
  onDraftSent,
  onSent,
}: {
  environmentId: EnvironmentId;
  target:
    | (CodexCloudTarget & { type: "new"; availability: CodexCloudAvailability })
    | { type: "existing"; id: string };
  initialPrompt?: string | undefined;
  onDraftSent?: (() => void) | undefined;
  onSent?: (summary: CodexCloudSummary) => void;
}) {
  const gt = useGT();
  const picker = useRef<HTMLInputElement>(null);
  const supportsImages = useEnvironment(environmentId)?.serverConfig?.haloCodexCloudImages === true;
  const allowed = useAtomValue(cloud.send.permissionAtom(environmentId));
  const send = useAtomCommand(cloud.send, quiet);
  const failureMessage = useFailureMessage();
  const key = JSON.stringify(
    target.type === "existing"
      ? [environmentId, target.type, target.id]
      : [environmentId, target.type, target.projectId, target.providerInstanceId],
  );
  const [seedConsumed, setSeedConsumed] = useState(false);
  const storedDraft = useDrafts((state) => state[key]);
  const effectiveInitial =
    !seedConsumed && isDraftEmpty(storedDraft) && initialPrompt ? initialPrompt : "";
  const draft = !isDraftEmpty(storedDraft)
    ? storedDraft!
    : effectiveInitial
      ? { ...emptyDraft, text: effectiveInitial }
      : emptyDraft;
  const { model, savedEnvironment, text, images } = draft;
  const edit = (patch: Partial<Draft>) => {
    const current = useDrafts.getState()[key];
    const base = !isDraftEmpty(current)
      ? current!
      : effectiveInitial
        ? { ...emptyDraft, text: effectiveInitial }
        : emptyDraft;
    if (!base.busy) {
      setSeedConsumed(true);
      useDrafts.setState({ [key]: { ...base, error: undefined, ...patch } });
    }
  };
  const unsupported = gt`This server does not support images in Codex Cloud.`;
  const attach = (files: FileList) => {
    if (!files.length || useDrafts.getState()[key]?.busy) return;
    const additions = Array.from(files, normalizeComposerImageFileMimeType).map((file) => ({
      file,
      mimeType: file.type,
      sizeBytes: file.size,
      name: file.name.trim().slice(0, 255) || "image",
    }));
    const error = supportsImages
      ? codexCloudImageError([...images, ...additions], text.trim())
      : unsupported;
    if (error) {
      edit({ error });
      return;
    }
    edit({
      images: [
        ...images,
        ...additions.map((image) => ({
          ...image,
          type: "image" as const,
          id: randomUUID(),
          previewUrl: URL.createObjectURL(image.file),
        })),
      ],
    });
  };
  const destination = savedEnvironment?.trim();
  const resolved =
    target.type === "existing"
      ? target
      : cloudDestination({
          projectId: target.projectId,
          providerInstanceId: target.providerInstanceId,
          availability: target.availability,
          savedEnvironment,
          model,
        });
  const imageError =
    images.length && !supportsImages ? unsupported : codexCloudImageError(images, text.trim());
  const ready =
    allowed && !draft.busy && !imageError && text.trim().length > 0 && resolved !== null;
  const submit = async () => {
    if (!ready || !resolved || useDrafts.getState()[key]?.busy) return;
    useDrafts.setState({ [key]: { ...draft, busy: true, error: undefined } });
    const uploaded = images.length ? await uploadImages(environmentId, images) : [];
    if (
      !uploaded ||
      (images.length && readEnvironment(environmentId)?.serverConfig?.haloCodexCloudImages !== true)
    ) {
      const error = uploaded ? unsupported : gt`Retry or remove failed uploads before sending.`;
      useDrafts.setState({ [key]: { ...draft, error } });
      return;
    }
    const input = {
      text: text.trim(),
      target: resolved,
      ...(uploaded.length ? { images: uploaded } : {}),
    };
    const sendKey = codexCloudSendKey(environmentId, input);
    const retry =
      draft.retry?.key === sendKey ? draft.retry : { key: sendKey, commandId: randomUUID() };
    const result = await send({ environmentId, input: { ...input, commandId: retry.commandId } });
    if (result._tag === "Failure") {
      const error = failureMessage(result);
      useDrafts.setState({ [key]: { ...draft, retry, error } });
      return;
    }
    images.forEach(releaseImage);
    setSeedConsumed(true);
    useDrafts.setState({ [key]: emptyDraft });
    onDraftSent?.();
    onSent?.(result.value);
  };
  if (!allowed) return <p role="status">{gt`You do not have permission to send messages.`}</p>;
  return (
    <div className="space-y-3">
      {target.type === "new" ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex flex-1 items-center gap-2 text-sm">
              <Checkbox
                checked={savedEnvironment !== null}
                disabled={draft.busy}
                onCheckedChange={(checked) => edit({ savedEnvironment: checked ? "" : null })}
              />
              {gt`Use a saved Codex environment`}
            </label>
            <div className="min-w-36 flex-1">
              <Input
                size="sm"
                aria-label={gt`Model`}
                maxLength={CODEX_CLOUD_OPTION_LIMIT}
                placeholder={gt`Model (optional)`}
                value={model}
                disabled={draft.busy}
                onChange={(event) => edit({ model: event.currentTarget.value })}
              />
            </div>
          </div>
          {savedEnvironment !== null ? (
            <div className="space-y-1">
              <Input
                size="sm"
                aria-label={gt`Environment ID`}
                maxLength={CODEX_CLOUD_OPTION_LIMIT}
                placeholder={gt`Environment ID`}
                value={savedEnvironment}
                disabled={draft.busy}
                onChange={(event) => edit({ savedEnvironment: event.currentTarget.value })}
              />
              <p className="text-xs text-muted-foreground">{gt`This environment overrides the project’s GitHub repository.`}</p>
            </div>
          ) : null}
        </>
      ) : null}
      {images.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={gt`Attached files`}>
          {images.map((image) => (
            <li key={image.id} className="relative size-20 overflow-hidden rounded-lg border">
              <img src={image.previewUrl} alt={image.name} className="size-full object-contain" />
              <span className="absolute end-1 top-1 flex">
                <Button
                  size="icon-xs"
                  variant="media-close"
                  disabled={draft.busy}
                  aria-label={gt`Remove ${{ name: image.name }}`}
                  onClick={() => {
                    releaseImage(image);
                    edit({ images: images.filter((item) => item !== image) });
                  }}
                >
                  <XIcon />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Textarea
        rows={3}
        maxLength={CODEX_CLOUD_PROMPT_LIMIT}
        value={text}
        disabled={draft.busy}
        aria-label={gt`Message Codex Cloud`}
        placeholder={gt`Message Codex Cloud`}
        onChange={(event) => edit({ text: event.currentTarget.value })}
        onPaste={(event) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          attach(event.clipboardData.files);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {supportsImages ? (
            <>
              <input
                type="file"
                ref={picker}
                hidden
                multiple
                accept={PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.join(",")}
                aria-label={gt`Files to attach`}
                onChange={(event) => {
                  if (event.currentTarget.files) attach(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />
              <Button
                size="icon-sm"
                variant="outline"
                disabled={draft.busy}
                aria-label={gt`Attach images`}
                onClick={() => picker.current?.click()}
              >
                <ImageIcon />
              </Button>
            </>
          ) : null}
          <CloudIcon className="size-4 shrink-0" />
          <span className="wrap-anywhere">
            {target.type === "new"
              ? destination === undefined
                ? target.availability.repository
                : destination || gt`Environment ID`
              : gt`Codex Cloud`}
          </span>
        </div>
        <Button size="sm" disabled={!ready} onClick={() => void submit()}>
          <SendIcon />
          {draft.busy ? gt`Sending…` : gt`Send to Codex Cloud`}
        </Button>
      </div>
      {imageError || draft.error ? (
        <p role="alert" className="wrap-anywhere text-sm text-destructive">
          {imageError || draft.error}
        </p>
      ) : null}
    </div>
  );
}
