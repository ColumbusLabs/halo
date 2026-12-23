import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT } from "gt-react";
import { CloudIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { create } from "zustand";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { ComposerControl } from "./ComposerControl";
import { resolveHaloDefaultModelSelection } from "./defaultModelPreset.halo";
import { modelBrand } from "./modelPresets.halo";

const Dialog = lazy(() => import("./CodexCloudDialog.halo"));

export interface CloudRequest {
  readonly id: number;
  readonly project: ScopedProjectRef | null;
  readonly newChat: boolean;
  readonly initialPrompt?: string | undefined;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
  readonly onSent?: (() => void) | undefined;
}

export interface OpenCodexCloudOptions {
  readonly initialPrompt?: string | undefined;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
  readonly onSent?: (() => void) | undefined;
}

const useRequest = create<{ request: CloudRequest | null }>(() => ({ request: null }));
let nextRequestId = 0;

export function openCodexCloud(
  project: ScopedProjectRef | null = null,
  newChat = false,
  options?: OpenCodexCloudOptions,
) {
  useRequest.setState({
    request: {
      id: ++nextRequestId,
      project,
      newChat,
      ...(options?.initialPrompt !== undefined ? { initialPrompt: options.initialPrompt } : {}),
      ...(options?.providerInstanceId !== undefined
        ? { providerInstanceId: options.providerInstanceId }
        : {}),
      ...(options?.onSent !== undefined ? { onSent: options.onSent } : {}),
    },
  });
}

export function CodexCloudDialogHost() {
  const request = useRequest((state) => state.request);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <Dialog
        key={request.id}
        request={request}
        onClose={() => useRequest.setState({ request: null })}
      />
    </Suspense>
  );
}

export function CodexCloudLauncher({
  project,
  initialPrompt,
  providerInstanceId,
  onSent,
  onClick,
}: {
  readonly project: ScopedProjectRef;
  readonly initialPrompt?: string | undefined;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
  readonly onSent?: (() => void) | undefined;
  readonly onClick?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div className="flex shrink-0">
      <ComposerControl
        size="xs"
        aria-label={gt`Codex Cloud`}
        title={gt`Codex Cloud`}
        onClick={() => {
          if (onClick) {
            onClick();
            return;
          }
          openCodexCloud(project, true, { initialPrompt, providerInstanceId, onSent });
        }}
      >
        <CloudIcon aria-hidden />
        <ComposerContextLabel>{gt`Cloud`}</ComposerContextLabel>
      </ComposerControl>
    </div>
  );
}

/** Draft-toolbar launcher gated to GPT/Codex selection and servers with Codex Cloud enabled. */
export function DraftCodexCloudLauncher({
  project,
  draftId,
}: {
  readonly project: ScopedProjectRef;
  readonly draftId: DraftId;
}) {
  const environment = useEnvironment(project.environmentId);
  const providers = useEnvironmentProviders().get(project.environmentId) ?? [];
  const draftSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(draftId);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const serverConfig = environment?.serverConfig;
  if (!serverConfig?.haloCodexCloud) return null;
  const projectSettings = resolveProjectSettings(serverConfig.settings, project.projectId);
  const effectiveSelection =
    draftSelection ??
    resolveHaloDefaultModelSelection({
      settings: serverConfig.settings,
      projectSettings,
      providers,
      projectId: project.projectId,
    });
  const provider = effectiveSelection
    ? providers.find((candidate) => candidate.instanceId === effectiveSelection.instanceId)
    : providers.find(
        (candidate) => candidate.enabled && candidate.installed && candidate.status === "ready",
      );
  const isGpt = effectiveSelection
    ? modelBrand(effectiveSelection.model, provider?.driver) === "openai"
    : provider?.driver === "codex";
  if (!isGpt) return null;
  const providerInstanceId = provider?.driver === "codex" ? provider.instanceId : null;
  return (
    <CodexCloudLauncher
      project={project}
      onClick={() => {
        const prompt = useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "";
        openCodexCloud(project, true, {
          initialPrompt: prompt,
          providerInstanceId,
          onSent: () => {
            const store = useComposerDraftStore.getState();
            if (prompt && store.getComposerDraft(draftId)?.prompt === prompt) {
              store.setPrompt(draftId, "");
            }
          },
        });
      }}
    />
  );
}
