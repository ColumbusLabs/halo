import { codexCloudSendKey } from "@t3tools/client-runtime/state/codexCloud";
import { codexCloudImageError, type CodexCloudSendInput } from "@t3tools/contracts/codexCloud.halo";
import type { ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-i18n";
import { m } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import {
  type DraftAttachment,
  readDraftAttachments,
  removePendingUpload,
  uploadPendingImage,
} from "../../state/composerAttachments.ts";
import { readComposerDraft } from "../../state/composerDrafts.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";

export function createCloudDraft(environmentId: EnvironmentId) {
  let attachments: readonly DraftAttachment[] = [];
  let retry: { key: string; input: CodexCloudSendInput } | null = null;
  let transfer: AbortController | null = null;

  function release(images: readonly ChatImageAttachment[] = []) {
    for (const image of images) removePendingUpload(environmentId, image.id);
  }

  function resetAttempt() {
    transfer?.abort();
    transfer = null;
    release(retry?.input.images);
    retry = null;
  }

  return {
    get attachments() {
      return attachments;
    },
    add(picked: readonly DraftAttachment[]) {
      if (picked.length) {
        resetAttempt();
        attachments = [...attachments, ...picked];
      }
      return attachments;
    },
    remove(id?: string) {
      resetAttempt();
      if (!attachments.length) return attachments;
      discardAttachmentFiles(attachments.filter((item) => id === undefined || item.id === id));
      attachments = id === undefined ? [] : attachments.filter((item) => item.id !== id);
      return attachments;
    },
    abortTransfer() {
      transfer?.abort();
    },
    resetAttempt,
    async prepare(draft: Pick<CodexCloudSendInput, "text" | "target">) {
      // A lost response may mean the server has already accepted these uploads. Replay
      // the original references until either the selection or the request changes.
      const key = codexCloudSendKey(environmentId, draft);
      if (retry?.key === key) return retry.input;
      resetAttempt();
      const problem = codexCloudImageError(attachments, draft.text);
      if (problem) return { error: problem };
      const controller = new AbortController();
      transfer = controller;
      const images: ChatImageAttachment[] = [];
      try {
        for (const attachment of attachments) {
          images.push(await uploadPendingImage(environmentId, attachment, controller.signal));
          if (controller.signal.aborted) return null;
        }
        const input = { ...draft, commandId: randomUUID(), ...(images.length ? { images } : {}) };
        retry = { key, input };
        return input;
      } catch (cause) {
        if (controller.signal.aborted) return null;
        return {
          error: cause instanceof Error ? cause.message : m(msg("Some images could not be read.")),
        };
      } finally {
        if (transfer === controller) transfer = null;
        if (retry?.input.images !== images) release(images);
      }
    },
  };
}

/** Only the text actually accepted by Cloud can leave the local composer. */
export function captureCloudDraft({ draftThreadId, environmentId }: DetailRoutes["CodexCloud"]) {
  if (!draftThreadId) return { text: "" };
  const key = `${environmentId}:${draftThreadId}`;
  const source = readComposerDraft(key);
  if (
    source.records.length ||
    readDraftAttachments(key).length ||
    source.text.includes("t3-context:")
  ) {
    return { text: null };
  }
  return {
    text: source.text,
    accepted(sent: string) {
      if (
        !sent ||
        sent !== source.text ||
        readComposerDraft(key) !== source ||
        readDraftAttachments(key).length
      )
        return;
      queueComposerDraft({ environmentId, threadId: draftThreadId }, "");
    },
  };
}

export function resolveCloudProvider<P extends { readonly instanceId: ProviderInstanceId }>(
  providers: readonly P[],
  instance: ProviderInstanceId | null,
  hasDraft: boolean,
) {
  return (
    providers.find((entry) => entry.instanceId === instance) ??
    (!hasDraft && providers.length === 1 ? providers[0] : undefined)
  );
}
