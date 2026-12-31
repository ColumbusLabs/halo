import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { M } from "gt-react-native";

import { selectIncomingShareAttachments } from "../features/sharing/incoming-share-model";
import { composerDraftEnvironmentId } from "../lib/composerAttachmentUploadQueue";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { appAtomRegistry } from "./atom-registry";
import { readDirectFileUploadRoute, readFileUploadBytes } from "./fileUploadRoute.halo";
import { environmentServerConfigsAtom } from "./server";
import { getComposerDraftSnapshot } from "./use-composer-drafts";

function draftServer(draftKey: string) {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const environmentId = composerDraftEnvironmentId(
    draftKey,
    configs.keys(),
    [],
    getComposerDraftSnapshot(draftKey),
  );
  const config = environmentId === null ? undefined : configs.get(environmentId);
  return { environmentId, config };
}

/** How much to copy for a draft: it may move to a server that takes more, and a direct route takes most. */
export async function readDraftFileCopyBytes(draftKey: string): Promise<number> {
  const { environmentId } = draftServer(draftKey);
  return environmentId === null
    ? PROVIDER_SEND_TURN_MAX_FILE_BYTES
    : Math.max(PROVIDER_SEND_TURN_MAX_FILE_BYTES, await readFileUploadBytes(environmentId));
}

/**
 * Keeps the attachments the draft's current server takes. Choosing another project changes that
 * server under the same key, so what a picker checked when it opened may no longer hold.
 */
export function selectDraftServerAttachments(
  draftKey: string,
  attachments: ReadonlyArray<DraftComposerAttachment>,
  m: M,
) {
  const { environmentId, config } = draftServer(draftKey);
  const capability = config?.environment.capabilities.fileAttachments;
  return selectIncomingShareAttachments(
    {
      attachments,
      maxFileAttachmentBytes: config
        ? (capability?.maxUploadBytes ?? null)
        : PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      directRoute: environmentId !== null && readDirectFileUploadRoute(environmentId, capability),
    },
    m,
  );
}
