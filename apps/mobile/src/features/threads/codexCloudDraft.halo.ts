import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";

import { modelBrand } from "./model-preset-switcher";

export function isGptModelSelection(
  selection: ModelSelection | null | undefined,
  provider: Pick<ServerProvider, "driver"> | null | undefined,
): boolean {
  return selection != null && modelBrand(selection.model, provider?.driver) === "openai";
}

export function codexCloudDraftParams(input: {
  readonly selectedProject: {
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
  } | null;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly isScratchDraft: boolean;
  readonly draftKey: string | null;
  readonly selectedProviderStatus: Pick<ServerProvider, "driver" | "instanceId"> | null;
}): {
  readonly environmentId: EnvironmentId | undefined;
  readonly projectId: ProjectId | undefined;
  readonly draftKey: string | undefined;
  readonly providerInstanceId: ProviderInstanceId | null;
} {
  return {
    environmentId: input.selectedProject?.environmentId ?? input.selectedEnvironmentId ?? undefined,
    projectId:
      !input.isScratchDraft && input.selectedProject ? input.selectedProject.id : undefined,
    draftKey: input.draftKey ?? undefined,
    providerInstanceId:
      input.selectedProviderStatus?.driver === "codex"
        ? input.selectedProviderStatus.instanceId
        : null,
  };
}
