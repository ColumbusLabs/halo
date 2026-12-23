import { useAtomValue } from "@effect/atom-react";
import {
  cloudDestination,
  createCodexCloudEnvironmentAtoms,
  isCodexCloudProvider,
} from "@t3tools/client-runtime/state/codexCloud";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CODEX_CLOUD_OPTION_LIMIT,
  CODEX_CLOUD_PROMPT_LIMIT,
  type CodexCloudSendInput,
  type CodexCloudSummary,
  codexCloudImageError,
} from "@t3tools/contracts/codexCloud.halo";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import type { DetailRoutes } from "../../routes.ts";
import { pickLocalAttachments, previewDraftAttachments } from "../../state/composerAttachments.ts";
import { formatQueryError } from "../../state/forge.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { composerSettingsAtom, environmentProjects } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm, copyText, dismissKeyboard } from "../../ui/uikit.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { ActionRow, ChoiceRow, FieldRow, Note, TextBlock } from "../settings/controls.tsx";
import { AttachButton, AttachmentStrip } from "../thread/AttachmentStrip.tsx";
import { captureCloudDraft, createCloudDraft, resolveCloudProvider } from "./cloudDraft.halo.ts";
import { newChatTargetsAtom } from "./newChatContext.ts";

const cloud = createCodexCloudEnvironmentAtoms(connectionAtomRuntime);

const statuses = {
  submitting: msg("Submitting"),
  running: msg("Running"),
  completed: msg("Completed"),
  failed: msg("Failed"),
  canceled: msg("Canceled"),
  needsInput: msg("Needs input"),
  uncertain: msg("Uncertain"),
};

function useCloudHost(environmentId: EnvironmentId) {
  const m = useMessages();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const host = useAtomValue(newChatTargetsAtom).find(
    (entry) => entry.environmentId === environmentId,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const blocked = !host?.connected
    ? m(msg("Reconnect to make changes."))
    : !config
      ? m(msg("Loading…"))
      : !config.haloCodexCloud
        ? m(msg("Codex Cloud is unavailable on this server."))
        : null;
  return { host, config, blocked, live: !blocked && focused && foreground };
}

function CloudField(props: {
  value: string;
  placeholder: string;
  busy: boolean;
  multiline?: boolean;
  onChange: (value: string) => void;
}) {
  const limit = props.multiline ? CODEX_CLOUD_PROMPT_LIMIT : CODEX_CLOUD_OPTION_LIMIT;
  if (props.busy) return <TextBlock lines={[props.value || props.placeholder]} />;
  return (
    <View>
      <FieldRow
        defaultValue={props.value}
        placeholder={props.placeholder}
        onChange={props.onChange}
        multiline={!!props.multiline}
      />
      {props.value.length > limit ? (
        <TextBlock tone="danger" lines={[`${props.value.length} / ${limit}`]} />
      ) : null}
    </View>
  );
}

function useCloudActions(environmentId: EnvironmentId, imagesEnabled: boolean, initialText = "") {
  const m = useMessages();
  const canSend = useAtomValue(cloud.send.permissionAtom(environmentId));
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [draft] = useState(() => createCloudDraft(environmentId));
  const [revision, setRevision] = useState(0);
  const [attachments, setAttachments] = useState(draft.attachments);
  const mounted = useRef(true);
  // A native picker or upload can outlive this screen. Release its private cache after it settles.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      draft.abortTransfer();
      if (!locked.current) draft.remove();
    };
  }, [draft]);

  const perform = async (operation: () => Promise<unknown>) => {
    if (locked.current) return;
    locked.current = true;
    dismissKeyboard();
    setBusy(true);
    setError(null);
    try {
      await operation();
    } finally {
      locked.current = false;
      if (!mounted.current) draft.remove();
      else setBusy(false);
    }
  };

  const run = async <Input,>(
    command: AtomCommand<
      { environmentId: EnvironmentId; input: Input },
      CodexCloudSummary,
      unknown
    >,
    input: Input,
  ) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      { environmentId, input },
      { reportFailure: false },
    );
    if (result._tag === "Success") return result.value;
    setError(formatQueryError(result.cause, m));
    return null;
  };

  const prompt = (target: CodexCloudSendInput["target"] | null, onSent?: (id: string) => void) => {
    const imageError =
      !imagesEnabled && attachments.length
        ? m(msg("This server does not support image uploads."))
        : codexCloudImageError(attachments, text.trim());
    const valid =
      canSend &&
      target &&
      !imageError &&
      text.trim().length > 0 &&
      text.length <= CODEX_CLOUD_PROMPT_LIMIT;
    const send = async () => {
      if (!valid || !target || draft.attachments !== attachments) return;
      const available = () =>
        !attachments.length ||
        appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
          ?.haloCodexCloudImages === true;
      if (!available()) {
        draft.resetAttempt();
        setError(m(msg("This server does not support image uploads.")));
        return;
      }
      const input = await draft.prepare({ target, text: text.trim() });
      if (!input || !mounted.current) return;
      if ("error" in input) {
        setError(input.error);
        return;
      }
      if (!available()) {
        draft.resetAttempt();
        setError(m(msg("This server does not support image uploads.")));
        return;
      }
      const sent = await run(cloud.send, input);
      if (!sent) return;
      setAttachments(draft.remove());
      setText("");
      setRevision((value) => value + 1);
      onSent?.(sent.id);
    };
    return (
      <GroupedSection key="prompt">
        <CloudField
          key={revision}
          placeholder={m(msg("Ask anything"))}
          value={text}
          onChange={setText}
          busy={busy}
          multiline
        />
        {attachments.length ? (
          <View layout={{ padding: 12 }}>
            <AttachmentStrip
              environmentId={environmentId}
              attachments={attachments}
              queued={[]}
              enabled={!busy}
              onRemove={(id) => {
                if (locked.current) return;
                setError(null);
                setAttachments(draft.remove(id));
              }}
              onPreview={(id) => {
                if (!locked.current) previewDraftAttachments(attachments, id);
              }}
              onRemoveQueued={() => {}}
              onPreviewQueued={() => {}}
            />
          </View>
        ) : null}
        {imageError ? <TextBlock tone="danger" lines={[imageError]} /> : null}
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {imagesEnabled ? (
            <AttachButton
              size={48}
              enabled={!busy}
              supportsFiles={false}
              onPick={(source) => {
                void perform(async () => {
                  const picked = await pickLocalAttachments({
                    environmentId,
                    source,
                    readDraftCount: () => draft.attachments.length,
                    imagesOnly: true,
                  });
                  setAttachments(draft.add(picked));
                });
              }}
            />
          ) : null}
          <View layout={{ flex: 1 }}>
            <ActionRow
              title={
                target?.type === "existing" ? m(msg("Send follow-up")) : m(msg("Start cloud task"))
              }
              icon="cloud"
              disabled={!valid}
              busy={busy}
              onPress={() => void perform(send)}
            />
          </View>
        </View>
      </GroupedSection>
    );
  };
  return {
    busy,
    canSend,
    error,
    clearError: () => setError(null),
    prompt,
    stop: (id: string, turnId: string) => perform(() => run(cloud.stop, { id, turnId })),
    archive: (id: string, archived: boolean) => perform(() => run(cloud.archive, { id, archived })),
    text,
    hasImages: attachments.length > 0,
  };
}

function ScopePicker<Id extends string>(props: {
  title: string;
  placeholder: string;
  options: readonly { id: Id; title: string }[];
  selected: Id | undefined;
  busy: boolean;
  select: (id: Id) => void;
}) {
  const disabled = props.busy || !props.options.length;
  return (
    <View>
      <GroupedRow
        title={props.title}
        subtitle={
          props.options.find((entry) => entry.id === props.selected)?.title ?? props.placeholder
        }
        chevron={!disabled}
        disabled={disabled}
      />
      {disabled ? null : (
        <MenuOverlay
          accessibilityTitle={props.title}
          items={props.options.map((entry) => ({
            id: entry.id,
            title: entry.title,
            group: props.title,
            on: entry.id === props.selected,
          }))}
          onSelect={(id) => {
            const next = props.options.find((entry) => entry.id === id);
            if (next && next.id !== props.selected) props.select(next.id);
          }}
        />
      )}
    </View>
  );
}

export function CodexCloudScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["CodexCloud"];
  const { environmentId, draftThreadId } = params;
  const theme = useTheme();
  const { host, config, blocked, live } = useCloudHost(environmentId);
  const [page, setPage] = useState<"new" | "history" | "archived">(
    draftThreadId ? "new" : "history",
  );
  const [projectId, setProjectId] = useState(params.projectId);
  const [savedEnvironment, setSavedEnvironment] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [draft] = useState(() => captureCloudDraft(params));
  const imagesEnabled = config?.haloCodexCloudImages === true;
  const actions = useCloudActions(environmentId, imagesEnabled, draft.text ?? "");
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      !isScratchProject(project, config?.scratchWorkspaceRoot),
  );
  const project = projects.find((entry) => entry.id === projectId);
  const providers = (config?.providers ?? []).filter(
    (provider) =>
      isCodexCloudProvider(provider) &&
      isManagedDriverAllowed(config?.managedPolicy, provider.driver) &&
      (!config?.settings ||
        resolveProjectProviderInstanceEnabled(
          config.settings,
          project?.id ?? null,
          provider.instanceId,
        )),
  );
  const [instance, setInstance] = useState<ProviderInstanceId | null>(() => {
    if (!draftThreadId) return null;
    const selected = appAtomRegistry.get(
      composerSettingsAtom({ environmentId, threadId: draftThreadId }),
    ).modelSelection;
    return (
      providers.find((provider) => provider.instanceId === selected?.instanceId)?.instanceId ?? null
    );
  });
  const provider = resolveCloudProvider(
    providers,
    instance,
    !!(actions.text || actions.hasImages || savedEnvironment || model),
  );
  // Pin an automatic choice before text entry so an account change cannot redirect the draft.
  if (provider && instance !== provider.instanceId) {
    actions.clearError();
    setInstance(provider.instanceId);
  }
  const listing = live && page !== "new" ? cloud.list({ environmentId, input: {} }) : null;
  const history = useOptionalAtomValue(listing);
  const sessions =
    history?._tag === "Success"
      ? history.value.filter((task) => task.archived === (page === "archived"))
      : null;
  const query =
    live && page === "new" && actions.canSend && project && provider
      ? cloud.availability({
          environmentId,
          input: { projectId: project.id, providerInstanceId: provider.instanceId },
        })
      : null;
  const availability = useOptionalAtomValue(query);
  const ready =
    availability?._tag === "Success" && !availability.waiting ? availability.value : null;
  const optionsValid =
    (savedEnvironment?.length ?? 0) <= CODEX_CLOUD_OPTION_LIMIT &&
    model.length <= CODEX_CLOUD_OPTION_LIMIT;
  const target = optionsValid
    ? cloudDestination({
        projectId: project?.id,
        providerInstanceId: provider?.instanceId,
        availability: ready,
        savedEnvironment,
        model,
      })
    : null;
  const resetDestination = () => {
    actions.clearError();
    setSavedEnvironment(savedEnvironment === null ? null : "");
    setModel("");
  };
  const open = (id: string) => {
    if (navigation.isFocused()) navigation.push("CodexCloudSession", { environmentId, id });
  };
  const sent = (id: string) => {
    if (projectId === params.projectId) draft.accepted?.(actions.text);
    setPage("history");
    open(id);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Codex Cloud")), subtitle: host?.label ?? environmentId }}
      />
      <ScrollPage paddingHorizontal={16} paddingTop={16} gap={16} paddingBottom={24}>
        <SegmentedControl
          key="pages"
          options={[
            { value: "new", label: m(msg("New task")) },
            { value: "history", label: m(msg("Cloud history")) },
            { value: "archived", label: m(msg("Archived")) },
          ]}
          selected={page}
          onSelect={(choice) => {
            if (!actions.busy) {
              dismissKeyboard();
              actions.clearError();
              setPage(choice);
            }
          }}
        />
        {blocked ? (
          <Note>{blocked}</Note>
        ) : page !== "new" ? (
          listing && history?._tag === "Failure" ? (
            <GroupedSection>
              <TextBlock tone="danger" lines={[formatQueryError(history.cause, m)]} />
              <ActionRow
                icon="arrow.clockwise"
                title={m(msg("Retry"))}
                onPress={() => appAtomRegistry.refresh(listing)}
              />
            </GroupedSection>
          ) : sessions === null ? (
            <Note>{m(msg("Loading…"))}</Note>
          ) : sessions.length === 0 ? (
            <Note>{m(msg("No cloud tasks yet."))}</Note>
          ) : (
            sessions.map((task) => (
              <GroupedSection key={task.id}>
                <GroupedRow
                  title={task.title}
                  subtitle={[
                    task.environmentId ?? task.repository,
                    m(statuses[task.status]),
                    task.providerInstanceId,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() => open(task.id)}
                  chevron
                />
              </GroupedSection>
            ))
          )
        ) : !actions.canSend ? (
          <Note>{m(msg("Limited permissions"))}</Note>
        ) : (
          <>
            <GroupedSection key="scope">
              <ScopePicker
                title={m(msg("Project"))}
                selected={project?.id}
                options={projects}
                placeholder={
                  projects.length ? m(msg("Choose project")) : m(msg("No projects available"))
                }
                busy={actions.busy}
                select={(id) => {
                  setProjectId(id);
                  setInstance(null);
                  resetDestination();
                }}
              />
              <ScopePicker
                title={m(msg("Provider"))}
                selected={provider?.instanceId}
                options={providers.map((entry) => ({
                  id: entry.instanceId,
                  title: entry.displayName ?? entry.instanceId,
                }))}
                placeholder={
                  providers.length
                    ? m(msg("Choose provider"))
                    : m(msg("No Codex providers available."))
                }
                busy={actions.busy}
                select={(id) => {
                  setInstance(id);
                  resetDestination();
                }}
              />
            </GroupedSection>
            {!query ? null : !ready?.available ? (
              <GroupedSection key="availability">
                <TextBlock
                  lines={[
                    availability?._tag === "Failure"
                      ? formatQueryError(availability.cause, m)
                      : (ready?.reason ?? m(msg("Loading…"))),
                  ]}
                />
                <ActionRow
                  icon="arrow.clockwise"
                  title={m(msg("Retry"))}
                  disabled={availability?.waiting}
                  onPress={() => appAtomRegistry.refresh(query)}
                />
              </GroupedSection>
            ) : (
              <GroupedSection
                key={`destination:${projectId}:${provider?.instanceId}`}
                title={m(msg("Destination"))}
                footer={
                  savedEnvironment === null
                    ? m(
                        msg(
                          "Codex uses the GitHub origin. Local changes and branch selections stay here.",
                        ),
                      )
                    : m(msg("Your saved Codex environment replaces the GitHub origin."))
                }
              >
                <ChoiceRow
                  title={m(msg("GitHub origin"))}
                  description={ready.repository ?? ""}
                  selected={savedEnvironment === null}
                  disabled={actions.busy}
                  onPress={() => {
                    actions.clearError();
                    setSavedEnvironment(null);
                  }}
                />
                <ChoiceRow
                  title={m(msg("Saved environment"))}
                  selected={savedEnvironment !== null}
                  disabled={actions.busy}
                  onPress={() => {
                    actions.clearError();
                    setSavedEnvironment(savedEnvironment ?? "");
                  }}
                />
                {savedEnvironment === null ? null : (
                  <CloudField
                    busy={actions.busy}
                    key="saved"
                    placeholder={m(msg("Environment ID"))}
                    value={savedEnvironment}
                    onChange={setSavedEnvironment}
                  />
                )}
                <CloudField
                  busy={actions.busy}
                  key="model"
                  placeholder={m(msg("Model (optional)"))}
                  value={model}
                  onChange={setModel}
                />
              </GroupedSection>
            )}
            {draft.text === null ? (
              <Note>
                {imagesEnabled
                  ? m(msg("Your local draft stays here. Select images separately for Codex Cloud."))
                  : m(
                      msg(
                        "Your local draft contains attachments or references. Start a text-only task here.",
                      ),
                    )}
              </Note>
            ) : null}
            {actions.prompt(target, sent)}
            {actions.error ? <Note tone="danger">{actions.error}</Note> : null}
          </>
        )}
      </ScrollPage>
    </View>
  );
}

export function CodexCloudSessionScreen() {
  const { environmentId, id } = useRoute().params as DetailRoutes["CodexCloudSession"];
  const theme = useTheme();
  const m = useMessages();
  const { host, config, blocked, live } = useCloudHost(environmentId);
  const actions = useCloudActions(environmentId, config?.haloCodexCloudImages === true);
  const mayStop = useAtomValue(cloud.stop.permissionAtom(environmentId));
  const mayArchive = useAtomValue(cloud.archive.permissionAtom(environmentId));
  const query = live ? cloud.session({ environmentId, input: { id } }) : null;
  const result = useOptionalAtomValue(query);
  const session = result?._tag === "Success" ? result.value : null;
  const nativeId = session?.nativeThreadId;
  const turnId = session?.turnId;
  const running = session?.status === "running" || session?.status === "submitting";
  const resume = nativeId ? `codex resume --cloud ${nativeId}` : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Codex Cloud")), subtitle: host?.label ?? environmentId }}
      />
      <ScrollPage paddingHorizontal={16} paddingTop={16} gap={16} paddingBottom={24}>
        {blocked ? (
          <Note>{blocked}</Note>
        ) : query && result?._tag === "Failure" ? (
          <GroupedSection>
            <TextBlock tone="danger" lines={[formatQueryError(result.cause, m)]} />
            <ActionRow
              icon="arrow.clockwise"
              title={m(msg("Retry"))}
              onPress={() => appAtomRegistry.refresh(query)}
            />
          </GroupedSection>
        ) : !session ? (
          <Note>{m(msg("Loading…"))}</Note>
        ) : (
          <>
            <GroupedSection key="header">
              <TextBlock
                title={session.title}
                lines={[
                  [m(statuses[session.status]), session.archived ? m(msg("Archived")) : null]
                    .filter(Boolean)
                    .join(" · "),
                  [
                    session.repository,
                    session.environmentId,
                    session.providerInstanceId,
                    session.model,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  session.detail,
                ]}
              />
              {mayStop && turnId && session.canStop ? (
                <ActionRow
                  icon="stop.fill"
                  title={m(msg("Stop"))}
                  disabled={actions.busy}
                  onPress={async () => {
                    if (
                      await confirm({
                        title: m(msg("Stop agent?")),
                        message: m(
                          msg(
                            "Stopping the CLI may leave the cloud task running. Check Codex before trying again.",
                          ),
                        ),
                        confirmText: m(msg({ context: "verb, confirm button" })`Stop`),
                        destructive: true,
                      })
                    )
                      void actions.stop(id, turnId);
                  }}
                />
              ) : null}
              {mayArchive && !running ? (
                <ActionRow
                  icon="archivebox"
                  title={session.archived ? m(msg("Restore")) : m(msg("Archive"))}
                  disabled={actions.busy}
                  onPress={() => void actions.archive(id, !session.archived)}
                />
              ) : null}
            </GroupedSection>
            {actions.error ? (
              <Note key="error" tone="danger">
                {actions.error}
              </Note>
            ) : null}
            {session.items.map((item) => (
              <View key={item.id} layout={{ gap: 6 }}>
                <Text fontSize={14} fontWeight="semibold" color={theme.secondary}>
                  {item.kind === "user"
                    ? m(msg("You"))
                    : item.kind === "assistant"
                      ? m(msg("Codex Cloud"))
                      : m(msg("Activity"))}
                </Text>
                {item.kind === "assistant" ? (
                  <Markdown
                    text={item.text}
                    streaming={running && session.items.at(-1)?.id === item.id}
                  />
                ) : (
                  <Text fontSize={16} numberOfLines={0} color={theme.foreground}>
                    {item.text}
                  </Text>
                )}
                {item.kind === "user" && item.imageNames?.length ? (
                  <Text fontSize={14} numberOfLines={0} color={theme.secondary}>
                    {item.imageNames.join(" · ")}
                  </Text>
                ) : null}
              </View>
            ))}
            {actions.canSend && session.canSend && !session.archived
              ? actions.prompt({ type: "existing", id })
              : null}
            {nativeId && resume ? (
              <GroupedSection key="resume">
                <GroupedRow
                  title={m(msg("Copy thread ID"))}
                  subtitle={nativeId}
                  icon="doc.on.doc"
                  onPress={() => copyText(nativeId)}
                />
                {running ? null : (
                  <GroupedRow
                    title={m(msg("Copy resume command"))}
                    subtitle={resume}
                    icon="terminal"
                    onPress={() => copyText(resume)}
                  />
                )}
              </GroupedSection>
            ) : null}
          </>
        )}
      </ScrollPage>
    </View>
  );
}
