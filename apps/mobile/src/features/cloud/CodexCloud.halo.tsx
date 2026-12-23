import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { cloudDestination, isCodexCloudProvider } from "@t3tools/client-runtime/state/codexCloud";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  CODEX_CLOUD_OPTION_LIMIT,
  CODEX_CLOUD_PROMPT_LIMIT,
  codexCloudImageError,
  type CodexCloudSummary,
} from "@t3tools/contracts/codexCloud.halo";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Keyboard, Platform, Pressable, View, type ScrollViewInstance } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import { useComposerBottomInset } from "../../components/ComposerSurface";
import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { IconButton } from "../../components/ui/IconButton";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { CHAT_CONTENT_MAX_WIDTH } from "../../lib/layout";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
} from "../../state/use-composer-drafts";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { cloudDraftText, cloudHost, cloudProvider } from "./cloudDraft.halo";
import { cloud, useCodexCloud } from "./useCodexCloud.halo";

type CloudParams = {
  environmentId?: EnvironmentId;
  projectId?: ProjectId;
  providerInstanceId?: ProviderInstanceId | null;
  draftKey?: string | null;
};

function useCloudStatus() {
  const gt = useGT();
  return {
    submitting: gt`Submitting`,
    running: gt`Running`,
    completed: gt`Completed`,
    canceled: gt`Canceled`,
    failed: gt`Failed`,
    needsInput: gt`Needs input`,
    uncertain: gt`Uncertain`,
  } satisfies Record<CodexCloudSummary["status"], string>;
}

function Choice<Id extends string>(props: {
  label: string;
  selected: Id | undefined;
  options: readonly { id: Id; title: string }[];
  onChange: (id: Id) => void;
  disabled: boolean;
}) {
  const selected = props.options.find(({ id }) => id === props.selected);
  const disabled = props.disabled || !props.options.length;
  const row = (
    <View className="min-h-12 flex-row items-center gap-3 px-4">
      <Text className="shrink text-sm text-foreground-muted">{props.label}</Text>
      <Text className="min-w-0 flex-1 text-right font-t3-medium" numberOfLines={1}>
        {selected?.title ?? "…"}
      </Text>
      {disabled ? null : (
        <SymbolView name="chevron.down" size={12} tintColorClassName="accent-icon-muted" />
      )}
    </View>
  );
  return disabled ? (
    row
  ) : (
    <Menu
      title={props.label}
      accessibilityLabel={props.label}
      actions={props.options.map((option) => ({
        ...option,
        state: option.id === props.selected ? "on" : "off",
      }))}
      onPressAction={({ nativeEvent }) => {
        const choice = props.options.find((option) => option.id === nativeEvent.event);
        if (choice && choice.id !== props.selected) props.onChange(choice.id);
      }}
    >
      <Pressable accessibilityRole="button" className="active:opacity-60">
        {row}
      </Pressable>
    </Menu>
  );
}

function CloudPage(props: {
  title: string;
  subtitle?: string | undefined;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const navigation = useNavigation();
  const bottomInset = useComposerBottomInset();
  const keyboard = useKeyboardState((state) => state.isVisible);
  return (
    <KeyboardAvoidingView className="flex-1 bg-screen" behavior="height" automaticOffset>
      <AppBar
        title={props.title}
        subtitle={props.subtitle ?? null}
        onBack={() => navigation.goBack()}
      />
      <ScreenContent surface="screen">
        {props.children}
        <View
          className="w-full self-center gap-2 px-3"
          style={{ maxWidth: CHAT_CONTENT_MAX_WIDTH, paddingBottom: keyboard ? 8 : bottomInset }}
        >
          {props.footer}
        </View>
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}

function Composer(props: {
  attachments: Pick<
    ReturnType<typeof useCodexCloud>,
    "images" | "supportsImages" | "addImages" | "removeImage"
  >;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  busy: boolean;
  disabled: boolean;
  label: string;
  placeholder: string;
  destination: string;
}) {
  const gt = useGT();
  const { images, supportsImages, addImages, removeImage } = props.attachments;
  const imageError = codexCloudImageError(images, props.value.trim());
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  return (
    <GlassSurface chrome="none" className="gap-1 rounded-[24px] p-2">
      {images.length > 0 ? (
        <ComposerAttachmentStrip
          attachments={images}
          onRemove={removeImage}
          onPressPreview={setPreview}
        />
      ) : null}
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {imageError ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {imageError}
        </Text>
      ) : null}
      <TextInput
        accessibilityLabel={props.placeholder}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        multiline
        maxLength={CODEX_CLOUD_PROMPT_LIMIT}
        value={props.value}
        editable={!props.busy}
        onChangeText={props.onChange}
        className="max-h-36 min-h-11 px-2 py-2 text-base text-foreground"
      />
      {props.value.length > CODEX_CLOUD_PROMPT_LIMIT ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {props.value.length} / {CODEX_CLOUD_PROMPT_LIMIT}
        </Text>
      ) : null}
      <View className="flex-row items-center gap-2 pl-2">
        {supportsImages ? (
          <IconButton
            icon="photo"
            accessibilityLabel={gt`Add attachment`}
            disabled={props.busy || props.disabled}
            onPress={() => void addImages(props.value.trim())}
          />
        ) : (
          <SymbolView name="cloud" size={17} tintColorClassName="accent-icon-muted" />
        )}
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={2}>
          {props.destination}
        </Text>
        <View className="max-w-[65%]">
          <Button
            label={props.label}
            tone="contrast"
            size="compact"
            loading={props.busy}
            disabled={
              props.disabled ||
              !!imageError ||
              (images.length > 0 && !supportsImages) ||
              !props.value.trim() ||
              props.value.length > CODEX_CLOUD_PROMPT_LIMIT
            }
            onPress={props.onSend}
          />
        </View>
      </View>
    </GlassSurface>
  );
}

function Notice({ children, retry }: { children: string | null; retry?: () => void }) {
  const gt = useGT();
  if (!children) return null;
  return (
    <View className="gap-1 px-1 py-1">
      <Text selectable accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
        {children}
      </Text>
      {retry ? <Button label={gt`Retry`} size="compact" onPress={retry} /> : null}
    </View>
  );
}

const contentStyle = {
  maxWidth: CHAT_CONTENT_MAX_WIDTH,
  width: "100%",
  alignSelf: "center",
  padding: 16,
  gap: 14,
} as const;

export function CodexCloudScreen({ route }: StaticScreenProps<CloudParams>) {
  const { environmentId, projectId, providerInstanceId, draftKey } = route.params;
  return (
    <CloudHome
      key={JSON.stringify([environmentId, projectId, providerInstanceId, draftKey])}
      params={route.params}
    />
  );
}

function CloudHome({ params }: { params: CloudParams }) {
  const gt = useGT();
  const status = useCloudStatus();
  const navigation = useNavigation();
  const hosts = useWorkspaceEnvironments().filter((host) => host.isEnabled);
  const { draftKey } = params;
  const [initialText] = useState(() =>
    draftKey ? cloudDraftText(getComposerDraftSnapshot(draftKey)) : "",
  );
  const [text, setText] = useState(initialText ?? "");
  const [selection, setSelection] = useState<CloudParams>(params);
  const environmentId = cloudHost(hosts, selection.environmentId);
  // The first catalog may arrive after the screen mounts. Keep its host even if the list reorders.
  if (environmentId && !selection.environmentId) setSelection({ ...selection, environmentId });
  const actions = useCodexCloud(environmentId);
  const { config, busy, blocked } = actions;
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      !isScratchProject(project, config?.scratchWorkspaceRoot),
  );
  const projectId = projects.find((project) => project.id === selection.projectId)?.id;
  const providers =
    config?.providers.filter(
      (provider) =>
        isCodexCloudProvider(provider) &&
        isManagedDriverAllowed(config.managedPolicy, provider.driver) &&
        resolveProjectProviderInstanceEnabled(
          config.settings,
          projectId ?? null,
          provider.instanceId,
        ),
    ) ?? [];
  const providerInstanceId = cloudProvider(
    providers,
    selection.providerInstanceId,
    text,
    actions.images.length > 0,
  );
  const [archived, setArchived] = useState(false);
  const [savedEnvironment, setSavedEnvironment] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const availability = useEnvironmentQuery(
    actions.live && environmentId && projectId && providerInstanceId && actions.canSend
      ? cloud.availability({ environmentId, input: { projectId, providerInstanceId } })
      : null,
  );
  const target = cloudDestination({
    projectId,
    providerInstanceId,
    availability: availability.successResult?.value ?? null,
    savedEnvironment,
    model,
  });
  const history = useEnvironmentQuery(
    actions.live && environmentId ? cloud.list({ environmentId, input: {} }) : null,
  );
  const sessions = history.data?.filter((session) => session.archived === archived);
  const destination =
    savedEnvironment === null
      ? (availability.data?.repository ?? gt`GitHub origin`)
      : savedEnvironment.trim() || gt`Saved environment`;
  const select = (next: CloudParams) => {
    if (busy) return;
    setSelection(next);
    actions.setError(null);
    setSavedEnvironment(savedEnvironment === null ? null : "");
    setModel("");
  };
  const pinProvider = () => {
    if (
      environmentId &&
      providerInstanceId &&
      selection.providerInstanceId !== providerInstanceId
    ) {
      setSelection({ ...selection, environmentId, providerInstanceId });
    }
  };
  const openSession = (id: string) => {
    if (environmentId && navigation.isFocused()) {
      Keyboard.dismiss();
      navigation.dispatch(StackActions.push("CodexCloudSession", { environmentId, id }));
    }
  };
  async function submit() {
    if (!target || busy || blocked) return;
    const result = await actions.submit({ text: text.trim(), target });
    if (!result) return;
    if (
      draftKey &&
      !actions.images.length &&
      environmentId === params.environmentId &&
      projectId === params.projectId &&
      initialText &&
      initialText === text &&
      cloudDraftText(getComposerDraftSnapshot(draftKey)) === initialText
    ) {
      clearComposerDraftContent(draftKey);
    }
    setText("");
    openSession(result.id);
  }
  const notice =
    (!hosts.length
      ? gt`No environments connected`
      : !environmentId
        ? gt`Choose environment`
        : blocked) ??
    (!actions.canSend
      ? gt`Limited permissions`
      : !projects.length
        ? gt`No projects available`
        : !projectId
          ? gt`Choose project`
          : !providers.length
            ? gt`No Codex providers available.`
            : !providerInstanceId
              ? gt`Choose provider`
              : (availability.error ?? availability.data?.reason ?? null));
  return (
    <CloudPage
      title={gt`Codex Cloud`}
      subtitle={actions.host?.environmentLabel}
      footer={
        <>
          <Notice>{actions.error}</Notice>
          <Composer
            attachments={{
              ...actions,
              addImages: () => {
                pinProvider();
                return actions.addImages();
              },
            }}
            value={text}
            onChange={(next) => {
              pinProvider();
              setText(next);
            }}
            busy={busy}
            disabled={!target || !!blocked || !actions.canSend}
            onSend={() => void submit()}
            destination={destination}
            label={gt`Start cloud task`}
            placeholder={gt`Ask anything`}
          />
        </>
      }
    >
      <LegendList
        renderScrollComponent={NativeScrollView}
        estimatedItemSize={72}
        recycleItems
        data={sessions ?? []}
        keyExtractor={(session) => session.id}
        className="flex-1"
        style={{ maxWidth: CHAT_CONTENT_MAX_WIDTH, alignSelf: "center", width: "100%" }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16 }}
        ListHeaderComponent={
          <View className="gap-3 pb-3">
            <View className="overflow-hidden rounded-[20px] bg-grouped-card">
              {hosts.length > 1 || !actions.host ? (
                <Choice
                  label={gt`Host`}
                  selected={environmentId ?? undefined}
                  options={hosts.map((host) => ({
                    id: host.environmentId,
                    title: host.environmentLabel,
                  }))}
                  disabled={busy}
                  onChange={(id) => select({ environmentId: id })}
                />
              ) : null}
              <Choice
                label={gt`Project`}
                selected={projectId}
                options={projects.map((project) => ({ id: project.id, title: project.title }))}
                disabled={busy}
                onChange={(id) => {
                  if (environmentId) select({ environmentId, projectId: id });
                }}
              />
              <Choice
                label={gt`Provider`}
                selected={providerInstanceId}
                options={providers.map((provider) => ({
                  id: provider.instanceId,
                  title: provider.displayName || provider.instanceId,
                }))}
                disabled={busy}
                onChange={(id) => {
                  if (environmentId)
                    select({ ...selection, environmentId, providerInstanceId: id });
                }}
              />
              <Choice
                label={gt`Destination`}
                selected={savedEnvironment === null ? "origin" : "saved"}
                options={[
                  { id: "origin", title: gt`GitHub origin` },
                  { id: "saved", title: gt`Saved environment` },
                ]}
                disabled={busy}
                onChange={(id) => setSavedEnvironment(id === "saved" ? "" : null)}
              />
              {savedEnvironment !== null ? (
                <TextInput
                  value={savedEnvironment}
                  maxLength={CODEX_CLOUD_OPTION_LIMIT}
                  onChangeText={setSavedEnvironment}
                  editable={!busy}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel={gt`Environment ID`}
                  placeholder={gt`Environment ID`}
                  placeholderTextColorClassName="accent-foreground-muted"
                  className="min-h-12 px-4 text-base text-foreground"
                />
              ) : null}
              <TextInput
                value={model}
                maxLength={CODEX_CLOUD_OPTION_LIMIT}
                onChangeText={setModel}
                editable={!busy}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={gt`Model (optional)`}
                placeholder={gt`Model (optional)`}
                placeholderTextColorClassName="accent-foreground-muted"
                className="min-h-12 px-4 text-base text-foreground"
              />
            </View>
            {initialText === null ? (
              <Notice>
                {actions.supportsImages
                  ? gt`Your local draft stays here. Select images separately for Codex Cloud.`
                  : gt`Your local draft contains attachments or references. Start a text-only task here.`}
              </Notice>
            ) : null}
            {availability.isPending ? <AppActivityIndicator /> : null}
            {notice ? (
              <Notice
                {...(availability.error || availability.data?.reason
                  ? { retry: availability.refresh }
                  : {})}
              >
                {notice}
              </Notice>
            ) : (
              <Text className="px-1 text-sm text-foreground-muted">
                {savedEnvironment === null
                  ? gt`Codex uses the GitHub origin. Local changes and branch selections stay here.`
                  : gt`Your saved Codex environment replaces the GitHub origin.`}
              </Text>
            )}
            <View className="flex-row items-center justify-between gap-2 pt-2">
              <Text className="shrink text-lg font-t3-medium">{gt`Cloud history`}</Text>
              <Chip
                label={gt`Archived`}
                icon="archivebox"
                selected={archived}
                onPress={() => setArchived(!archived)}
              />
            </View>
            {history.error ? <Notice retry={history.refresh}>{history.error}</Notice> : null}
            {history.isPending && !history.data ? <AppActivityIndicator /> : null}
            {sessions?.length === 0 ? <Notice>{gt`No cloud tasks yet.`}</Notice> : null}
          </View>
        }
        renderItem={({ item: session }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openSession(session.id)}
            disabled={busy}
            className="gap-1 border-b border-border-subtle py-3 active:opacity-60"
          >
            <View className="flex-row items-center gap-2">
              <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium">
                {session.title}
              </Text>
              <Text className="text-xs text-foreground-muted">
                <RelativeTime timestamp={session.updatedAt} />
              </Text>
            </View>
            <Text numberOfLines={1} className="text-sm text-foreground-muted">
              {status[session.status]} · {session.environmentId ?? session.repository}
            </Text>
          </Pressable>
        )}
      />
    </CloudPage>
  );
}

export function CodexCloudSessionScreen({
  route,
}: StaticScreenProps<{ environmentId: EnvironmentId; id: string }>) {
  const { environmentId, id } = route.params;
  return (
    <CloudSession key={JSON.stringify([environmentId, id])} environmentId={environmentId} id={id} />
  );
}

function CloudSession({ environmentId, id }: { environmentId: EnvironmentId; id: string }) {
  const gt = useGT();
  const status = useCloudStatus();
  const actions = useCodexCloud(environmentId);
  const detail = useEnvironmentQuery(
    actions.live ? cloud.session({ environmentId, input: { id } }) : null,
  );
  const session = detail.data;
  const [text, setText] = useState("");
  const scroll = useRef<ScrollViewInstance>(null);
  const following = useRef(true);
  const turnId = session?.turnId;
  const busy = session?.status === "running" || session?.status === "submitting";
  const nativeId = session?.nativeThreadId;
  async function submit() {
    if (!session?.canSend || session.archived || actions.busy || actions.blocked) return;
    following.current = true;
    if (await actions.submit({ text: text.trim(), target: { type: "existing", id } })) {
      setText("");
    }
  }
  return (
    <CloudPage
      title={gt`Codex Cloud`}
      subtitle={actions.host?.environmentLabel}
      footer={
        <>
          <Notice>{actions.error}</Notice>
          {session ? (
            <>
              <View className="flex-row flex-wrap items-center gap-2 px-1 py-2">
                {busy ? <AppActivityIndicator /> : null}
                <Text accessibilityLiveRegion="polite" className="flex-1 text-sm font-t3-medium">
                  {session.archived ? gt`Archived` : status[session.status]}
                </Text>
                {session.canStop && turnId && actions.canStop ? (
                  <Button
                    label={gt`Stop`}
                    icon="stop.fill"
                    size="compact"
                    disabled={actions.busy}
                    onPress={() =>
                      Dialog.confirm({
                        title: gt`Stop agent?`,
                        message: gt`Stopping the CLI may leave the cloud task running. Check Codex before trying again.`,
                        confirmText: gt({ context: "verb, confirm button" })`Stop`,
                        destructive: true,
                        onConfirm: () => void actions.stop(session, turnId),
                      })
                    }
                  />
                ) : null}
                {!busy && actions.canArchive ? (
                  <Button
                    label={session.archived ? gt`Restore` : gt`Archive`}
                    icon="archivebox"
                    size="compact"
                    disabled={actions.busy}
                    onPress={() => void actions.toggleArchive(session)}
                  />
                ) : null}
              </View>
              {actions.canSend && !session.archived ? (
                <Composer
                  attachments={actions}
                  value={text}
                  onChange={setText}
                  destination={session.environmentId ?? session.repository}
                  label={gt`Send follow-up`}
                  placeholder={gt`Ask anything`}
                  busy={actions.busy}
                  disabled={!session.canSend}
                  onSend={() => void submit()}
                />
              ) : null}
            </>
          ) : null}
        </>
      }
    >
      <NativeScrollView
        ref={scroll}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={contentStyle}
        onScroll={({
          nativeEvent: { contentOffset, contentSize, layoutMeasurement, contentInset },
        }) => {
          following.current =
            contentSize.height +
              (contentInset?.bottom ?? 0) -
              contentOffset.y -
              layoutMeasurement.height <
            60;
        }}
        onContentSizeChange={() => {
          if (following.current) scroll.current?.scrollToEnd({ animated: false });
        }}
        onLayout={() => {
          if (following.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        {actions.blocked ? <Notice>{actions.blocked}</Notice> : null}
        {detail.error ? <Notice retry={detail.refresh}>{detail.error}</Notice> : null}
        {detail.isPending && !session ? <AppActivityIndicator /> : null}
        {session ? (
          <>
            <View className="gap-1">
              <Text selectable className="text-lg font-t3-medium">
                {session.title}
              </Text>
              <Text selectable className="text-sm text-foreground-muted">
                {[session.repository, session.providerInstanceId, session.model]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {session.environmentId ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {gt`Saved environment`} · {session.environmentId}
                </Text>
              ) : null}
            </View>
            {session.items.map((item) =>
              item.kind === "activity" ? (
                <Text key={item.id} selectable className="text-sm text-foreground-muted">
                  {item.text}
                </Text>
              ) : (
                <View
                  key={item.id}
                  className={
                    item.kind === "user"
                      ? "max-w-[90%] self-end rounded-[20px] bg-subtle px-4 py-3"
                      : "gap-1 py-1"
                  }
                >
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {item.kind === "user" ? gt`You` : "Codex"}
                  </Text>
                  <Text selectable className="text-base leading-6">
                    {item.text}
                  </Text>
                  {item.kind === "user" && item.imageNames?.length ? (
                    <View className="flex-row items-center gap-1">
                      <SymbolView name="photo" size={14} tintColorClassName="accent-icon-muted" />
                      <Text selectable className="shrink text-sm text-foreground-muted">
                        {item.imageNames.join(" · ")}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ),
            )}
            <Notice>{session.detail ?? null}</Notice>
            {nativeId ? (
              <View className="gap-2 pt-2">
                <Text className="font-mono text-xs text-foreground-muted" selectable>
                  {nativeId}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    label={gt`Copy thread ID`}
                    size="compact"
                    onPress={() => copyTextWithHaptic(nativeId)}
                  />
                  {!busy ? (
                    <Button
                      label={gt`Copy resume command`}
                      size="compact"
                      onPress={() => copyTextWithHaptic(`codex resume --cloud ${nativeId}`)}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </NativeScrollView>
    </CloudPage>
  );
}
