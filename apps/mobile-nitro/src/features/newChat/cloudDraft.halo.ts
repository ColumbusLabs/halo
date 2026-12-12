import type { ProviderInstanceId } from "@t3tools/contracts";
import type { DetailRoutes } from "../../routes.ts";
import { readDraftAttachments } from "../../state/composerAttachments.ts";
import { readComposerDraft } from "../../state/composerDrafts.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";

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
