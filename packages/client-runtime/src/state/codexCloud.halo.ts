import type {
  CodexCloudAvailability,
  CodexCloudSendInput,
} from "@t3tools/contracts/codexCloud.halo";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function isCodexCloudProvider(provider: ServerProvider) {
  return provider.driver === "codex" && provider.enabled && provider.installed;
}

export function cloudDestination(input: {
  projectId: ProjectId | undefined;
  providerInstanceId: ProviderInstanceId | undefined;
  availability: CodexCloudAvailability | null;
  savedEnvironment: string | null;
  model: string;
}): CodexCloudSendInput["target"] | null {
  const { projectId, providerInstanceId, availability } = input;
  const environmentId = input.savedEnvironment?.trim();
  const model = input.model.trim();
  if (
    !projectId ||
    !providerInstanceId ||
    !availability?.available ||
    !availability.repository ||
    !availability.binding ||
    (input.savedEnvironment !== null && !environmentId)
  )
    return null;
  return {
    type: "new",
    projectId,
    providerInstanceId,
    repository: availability.repository,
    binding: availability.binding,
    ...(environmentId ? { environmentId } : {}),
    ...(model ? { model } : {}),
  };
}

export function codexCloudSendKey(
  environmentId: EnvironmentId,
  { text, target, images }: Omit<CodexCloudSendInput, "commandId">,
) {
  const imageIds = images?.map((image) => image.id);
  return JSON.stringify(
    target.type === "existing"
      ? [environmentId, target.type, target.id, text, imageIds]
      : [
          environmentId,
          target.type,
          target.projectId,
          target.providerInstanceId,
          target.repository,
          target.binding,
          target.environmentId,
          target.model,
          text,
          imageIds,
        ],
  );
}

export function createCodexCloudEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const availability = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "codex-cloud:availability",
    tag: WS_METHODS.codexCloudAvailability,
    idleTtlMs: 0,
  });
  return {
    availability,
    list: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "codex-cloud:list",
      tag: WS_METHODS.codexCloudSubscribeList,
      idleTtlMs: 0,
    }),
    session: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "codex-cloud:session",
      tag: WS_METHODS.codexCloudSubscribe,
      idleTtlMs: 0,
    }),
    send: createEnvironmentRpcCommand(runtime, {
      label: "codex-cloud:send",
      tag: WS_METHODS.codexCloudSend,
      onSettled: ({ environmentId, input: { target } }, registry, exit) => {
        if (exit._tag === "Success" || target.type !== "new") return Effect.void;
        const { projectId, providerInstanceId } = target;
        return Effect.sync(() =>
          registry.refresh(
            availability({ environmentId, input: { projectId, providerInstanceId } }),
          ),
        );
      },
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "codex-cloud:stop",
      tag: WS_METHODS.codexCloudStop,
    }),
    archive: createEnvironmentRpcCommand(runtime, {
      label: "codex-cloud:archive",
      tag: WS_METHODS.codexCloudArchive,
    }),
  };
}
