import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  codexCloudSendKey,
  createCodexCloudEnvironmentAtoms,
} from "@t3tools/client-runtime/state/codexCloud";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  codexCloudImageError,
  type CodexCloudSendInput,
  type CodexCloudSummary,
} from "@t3tools/contracts/codexCloud.halo";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAppForeground } from "../../lib/appState";
import { pickComposerImages, type DraftComposerImageAttachment } from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { createCloudImageDraft } from "./cloudImages.halo";

export const cloud = createCodexCloudEnvironmentAtoms(connectionAtomRuntime);

export function useCodexCloud(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const messages = useMessages();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const hosts = useWorkspaceEnvironments();
  const host = hosts.find(
    (candidate) => candidate.isEnabled && candidate.environmentId === environmentId,
  );
  const config = useEnvironmentServerConfig(environmentId);
  const canSend = useAtomValue(cloud.send.permissionAtom(environmentId));
  const canArchive = useAtomValue(cloud.archive.permissionAtom(environmentId));
  const canStop = useAtomValue(cloud.stop.permissionAtom(environmentId));
  const send = useAtomCommand(cloud.send, { reportFailure: false });
  const archive = useAtomCommand(cloud.archive, { reportFailure: false });
  const stop = useAtomCommand(cloud.stop, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [images, setImages] = useState<readonly DraftComposerImageAttachment[]>([]);
  const [draft] = useState(createCloudImageDraft);
  const active = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep native files alive through an in-flight picker or upload, then release them on exit
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (!pending.current) draft.remove();
    };
  }, [draft]);
  const supportsImages = config?.haloCodexCloudImages === true;
  const unavailable = gt`This server does not support image uploads.`;
  const retry = useRef<{ key: string; commandId: string } | null>(null);
  const blocked =
    host?.connectionState !== "connected"
      ? gt`Reconnect to make changes.`
      : !config
        ? gt`Loading…`
        : !config.haloCodexCloud
          ? gt`Codex Cloud is unavailable on this server.`
          : null;

  function finish() {
    pending.current = false;
    if (!active.current) draft.remove();
    setBusy(false);
  }

  async function addImages(text = "") {
    if (pending.current || blocked || !canSend || !supportsImages) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    await pickComposerImages({ existingCount: images.length })
      .then((picked) => {
        const next = draft.add(picked.images);
        const problem = codexCloudImageError(next, text);
        if (problem) {
          for (const image of picked.images) draft.remove(image.id);
          setError(problem);
          return;
        }
        setImages(next);
        setError(picked.error);
      })
      .catch((cause) => {
        setError(errorDisplayMessage(cause, messages) ?? gt`Could not open the photo library.`);
      })
      .finally(finish);
  }

  async function run(request: () => Promise<AtomCommandResult<CodexCloudSummary, unknown>>) {
    if (pending.current || blocked) return null;
    pending.current = true;
    setBusy(true);
    setError(null);
    const result = await request().finally(finish);
    if (AsyncResult.isSuccess(result)) return result.value;
    setError(
      isAtomCommandInterrupted(result)
        ? messages(ENVIRONMENT_REQUEST_INTERRUPTED)
        : errorDisplayMessage(squashAtomCommandFailure(result), messages)?.trim() ||
            gt`The environment request failed.`,
    );
    return null;
  }

  return {
    host,
    config,
    busy,
    blocked,
    live: !blocked && focused && foreground,
    error: images.length && !supportsImages ? unavailable : error,
    setError,
    images,
    supportsImages,
    addImages,
    removeImage: (id: string) => {
      if (pending.current) return;
      setImages(draft.remove(id));
      setError(null);
    },
    canSend,
    canArchive,
    canStop,
    submit: async (input: Pick<CodexCloudSendInput, "text" | "target">) => {
      if (!environmentId || !canSend || !input.text.trim() || pending.current) return null;
      if (images.length) {
        const problem = supportsImages ? codexCloudImageError(images, input.text) : unavailable;
        if (problem) {
          setError(problem);
          return null;
        }
      }
      const result = await run(async () => {
        let payload: Omit<CodexCloudSendInput, "commandId"> = input;
        if (images.length) {
          const uploaded = await settlePromise(async () => {
            const refs = await draft.upload(environmentId);
            if (
              !appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
                ?.haloCodexCloudImages
            ) {
              // A lost send receipt still needs the original upload IDs for replay.
              if (!retry.current) draft.discardUploads(environmentId);
              throw new Error(unavailable);
            }
            return refs;
          });
          if (AsyncResult.isFailure(uploaded)) return AsyncResult.failure(uploaded.cause);
          payload = { ...input, images: uploaded.value };
        }
        const key = codexCloudSendKey(environmentId, payload);
        if (retry.current?.key !== key) retry.current = { key, commandId: uuidv4() };
        return send({ environmentId, input: { ...payload, commandId: retry.current.commandId } });
      });
      if (result) {
        retry.current = null;
        setImages(draft.remove());
      }
      return result;
    },
    toggleArchive: (session: CodexCloudSummary) =>
      environmentId &&
      canArchive &&
      run(() => archive({ environmentId, input: { id: session.id, archived: !session.archived } })),
    stop: (session: CodexCloudSummary, turnId: string) =>
      environmentId &&
      canStop &&
      session.canStop &&
      run(() => stop({ environmentId, input: { id: session.id, turnId } })),
  };
}
