import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { HaloSendLaterAction } from "@t3tools/contracts/haloSendLater.halo";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
} from "@t3tools/contracts/providerPolicy";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { createHaloSendLaterAtoms } from "@t3tools/client-runtime/state/haloSendLater";
import {
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { currentThreadGroup } from "@t3tools/client-runtime/state/thread-groups";
import { restoreAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, type M, msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { prepareTurnAttachments } from "../lib/attachmentUpload";
import { serializeComposerMessageForServer, uploadedComposerContext } from "../lib/composerContext";
import { buildProjectThreadStartTurnInput } from "../lib/projectThreadStartTurn";
import { appAtomRegistry } from "./atom-registry";
import { uploadComposerAttachmentShared } from "./composer-attachment-uploads";
import { gitEnvironment } from "./git";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import {
  resolveQueuedThreadSettings,
  type QueuedThreadCreation,
  type QueuedThreadMessage,
} from "./thread-outbox-model";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  clearComposerDraftContent,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  scheduleUnusedComposerAttachmentCleanup,
  type ComposerDraft,
} from "./use-composer-drafts";
import { workspaceConnections } from "./workspace";

const sendLater = createHaloSendLaterAtoms(connectionAtomRuntime, {
  configValueAtom: serverEnvironment.configValueAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
});
export const { heldAtom, heldNewChatsAtom } = sendLater;

function isEnvironmentConnected(environmentId: EnvironmentId): boolean {
  return appAtomRegistry
    .get(workspaceConnections.environmentsAtom)
    .some(
      (environment) =>
        environment.environmentId === environmentId && environment.connectionState === "connected",
    );
}

function environmentName(environmentId: EnvironmentId, m: M): string {
  return (
    appAtomRegistry
      .get(workspaceConnections.environmentsAtom)
      .find((environment) => environment.environmentId === environmentId)?.environmentLabel ??
    m(msg("your computer"))
  );
}

/** Edits, moves, sends or cancels a held message. Alerts and returns false when it could not. */
export async function changeHeldMessage(
  environmentId: EnvironmentId,
  action: Exclude<HaloSendLaterAction, { type: "hold" }>,
): Promise<boolean> {
  const m = await getMessages();
  if (!isEnvironmentConnected(environmentId)) {
    Dialog.alert(
      m(msg("Scheduled message not changed")),
      m(msg`Halo can't reach ${{ computer: environmentName(environmentId, m) }} right now.`),
    );
    return false;
  }
  const changed = await runAtomCommand(appAtomRegistry, sendLater.act, {
    environmentId,
    input: action,
  });
  if (!AsyncResult.isFailure(changed)) return true;
  Dialog.alert(
    m(msg("Scheduled message not changed")),
    errorDisplayMessage(squashAtomCommandFailure(changed), m) ?? m(msg("Try again in a moment.")),
  );
  return false;
}

async function checkoutWorkspace(
  message: QueuedThreadMessage,
  creation: QueuedThreadCreation,
  m: M,
): Promise<QueuedThreadCreation> {
  if (!creation.pullRequestReference || !creation.projectCwd) return creation;
  const checkout = await runAtomCommand(appAtomRegistry, gitEnvironment.preparePullRequestThread, {
    environmentId: message.environmentId,
    input: {
      cwd: creation.projectCwd,
      reference: creation.pullRequestReference,
      mode: "worktree",
    },
  });
  if (AsyncResult.isFailure(checkout)) throw squashAtomCommandFailure(checkout);
  if (!checkout.value.worktreePath || !checkout.value.isOnPullRequestHead) {
    throw new Error(m(msg("Its branch has local changes. Resolve them before trying again.")));
  }
  return {
    ...creation,
    workspaceMode: "local",
    branch: checkout.value.branch,
    worktreePath: checkout.value.worktreePath,
    startFromOrigin: false,
  };
}

async function hold(
  message: QueuedThreadMessage,
  sendAt: string,
  thread: EnvironmentThreadShell | null,
  m: M,
): Promise<void> {
  const { environmentId, creation } = message;
  const prepared = await Effect.runPromise(
    prepareTurnAttachments({
      environmentId,
      attachments: message.attachments,
      supportsImageUploads: true,
      uploadAttachment: (attachment) => uploadComposerAttachmentShared(environmentId, attachment),
    }),
  );
  if (prepared.status !== "ready") throw new Error(m(msg("An attachment could not upload.")));
  const modelSelection = message.modelSelection ?? thread?.modelSelection;
  if (modelSelection === undefined) throw new Error(m(msg("Choose a model first.")));
  const settings = resolveQueuedThreadSettings(
    message,
    {
      modelSelection,
      runtimeMode: thread?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
      interactionMode: thread?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
    },
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.providers,
  );
  const content = serializeComposerMessageForServer(
    restoreAttachmentOnlyBootstrapPrompt(message.text, prepared.attachments.length > 0),
    uploadedComposerContext(message.context, message.attachments, prepared.attachments),
  );
  const workspace = creation ? await checkoutWorkspace(message, creation, m) : undefined;
  const input = workspace
    ? buildProjectThreadStartTurnInput(
        {
          projectId: workspace.projectId,
          projectCwd: workspace.projectCwd ?? "",
          threadId: message.threadId,
          commandId: message.commandId,
          messageId: message.messageId,
          createdAt: message.createdAt,
          titleText: message.text,
          ...content,
          uploadedAttachments: prepared.attachments,
          ...settings,
          workspaceMode: workspace.workspaceMode,
          branch: workspace.branch,
          worktreePath: workspace.worktreePath,
          startFromOrigin: workspace.startFromOrigin ?? false,
          ...(workspace.repositories === undefined
            ? {}
            : { worktreeRepositories: workspace.repositories }),
          ...(workspace.group &&
          appAtomRegistry.get(serverEnvironment.threadGroupsEnabledAtom(environmentId))
            ? {
                group: currentThreadGroup(
                  workspace.group,
                  appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
                ),
              }
            : {}),
        },
        m,
      )
    : {
        commandId: message.commandId,
        creationSource: "mobile" as const,
        threadId: message.threadId,
        message: {
          messageId: message.messageId,
          role: "user" as const,
          ...content,
          attachments: prepared.attachments,
        },
        titleSeed: deriveThreadTitleSeed(
          { text: message.text, attachments: message.attachments },
          m,
        ),
        ...settings,
        createdAt: message.createdAt,
        dispatchMode: "queue" as const,
        ...(message.freshContext ? { freshContext: true } : {}),
      };
  const held = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
    environmentId,
    input: { ...input, haloSendAt: sendAt },
  });
  if (AsyncResult.isFailure(held)) throw squashAtomCommandFailure(held);
}

/**
 * Hands a message to its computer to send at `sendAt`. The draft stays until the computer has the
 * message, so a failure alerts and loses nothing. Returns the message's id once it is held.
 */
export async function holdThreadMessage(input: {
  readonly message: QueuedThreadMessage;
  readonly sendAt: string;
  readonly thread: EnvironmentThreadShell | null;
  readonly draftKey: string;
}): Promise<MessageId | null> {
  const { message, draftKey } = input;
  const m = await getMessages();
  if (!isEnvironmentConnected(message.environmentId)) {
    const computer = environmentName(message.environmentId, m);
    Dialog.alert(
      m(msg("Message not scheduled")),
      m(
        msg`Halo can't reach ${{ computer }} right now. Your message is still in the box, so try again once you're connected.`,
      ),
    );
    return null;
  }
  const draft = getComposerDraftSnapshot(draftKey);
  const held = await settlePromise(() => hold(message, input.sendAt, input.thread, m));
  if (AsyncResult.isFailure(held)) {
    const error = squashAtomCommandFailure(held);
    console.warn("[send-later] could not schedule a message", error);
    Dialog.alert(
      m(msg("Message not scheduled")),
      errorDisplayMessage(error, m) ?? m(msg("Your message is still in the box. Try again.")),
    );
    return null;
  }
  clearHeldDraft(draftKey, draft, message.creation !== undefined);
  return message.messageId;
}

/** Leaves the draft alone when it was edited while the message was on its way. */
function clearHeldDraft(draftKey: string, held: ComposerDraft, newChat: boolean): void {
  const current = getComposerDraftSnapshot(draftKey);
  if (
    current.text !== held.text ||
    current.attachments.length !== held.attachments.length ||
    current.attachments.some((attachment, index) => attachment.id !== held.attachments[index]?.id)
  )
    return;
  clearComposerDraftContent(draftKey, {
    ...(newChat ? { clearModelSelection: true, clearWorkspaceSelection: true } : {}),
    deferAttachmentCleanup: true,
  });
  // A kill before the debounced save would bring the scheduled message back as a draft.
  void flushComposerDrafts().catch((error) => {
    console.warn("[composer-drafts] failed to persist a scheduled draft", error);
  });
  scheduleUnusedComposerAttachmentCleanup(held.attachments);
}
