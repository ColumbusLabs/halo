import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HaloSendLaterAction } from "@t3tools/contracts/haloSendLater.halo";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { createHaloSendLaterAtoms } from "@t3tools/client-runtime/state/haloSendLater";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { threadEnvironment } from "./threads";

const sendLater = createHaloSendLaterAtoms(connectionAtomRuntime, {
  configValueAtom: serverEnvironment.configValueAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
});
export const { heldAtom, heldNewChatsAtom } = sendLater;

export function offersSendLater(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.haloSendLater === true
  );
}

/** Edits, moves, sends or cancels a held message. Says why and returns false when it could not. */
export async function changeHeldMessage(
  environmentId: EnvironmentId,
  action: Exclude<HaloSendLaterAction, { type: "hold" }>,
): Promise<boolean> {
  const changed = await runAtomCommand(
    appAtomRegistry,
    sendLater.act,
    { environmentId, input: action },
    { reportFailure: false },
  );
  if (changed._tag === "Success") return true;
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Scheduled message not changed")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(changed), m) ??
        m(msg("Try again in a moment.")),
    }),
  );
  return false;
}

type StartTurnInput = Parameters<typeof threadEnvironment.startTurn.run>[1]["input"];
type Bootstrap = NonNullable<StartTurnInput["bootstrap"]>;

/** Hands a composed message to its server to send at `sendAt`; the same request a send makes. */
export function holdComposerMessage(input: {
  readonly environmentId: EnvironmentId;
  readonly sendAt: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly message: StartTurnInput["message"] & { readonly messageId: MessageId };
  readonly settings: Required<
    Pick<StartTurnInput, "modelSelection" | "runtimeMode" | "interactionMode">
  >;
  readonly freshContext: boolean;
  /** Null for a reply in a chat that exists. */
  readonly newChat: Pick<
    NonNullable<Bootstrap["createThread"]>,
    "branch" | "worktreePath" | "group"
  > | null;
  /** The chat's own title, for one whose first message makes its worktree. */
  readonly existingTitle: string;
  readonly prepareWorktree: Bootstrap["prepareWorktree"] | null;
}) {
  const { environmentId, newChat, prepareWorktree, projectId, settings, title } = input;
  const createdAt = new Date().toISOString();
  return runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId,
      input: {
        threadId: input.threadId,
        message: input.message,
        ...settings,
        titleSeed: title,
        // Waits for work that is running when its time comes.
        dispatchMode: "queue",
        ...(input.freshContext ? { freshContext: true } : {}),
        ...(newChat === null && !prepareWorktree
          ? {}
          : {
              bootstrap: {
                ...(newChat === null
                  ? { existingThread: { projectId, title: input.existingTitle } }
                  : { createThread: { projectId, title, ...settings, ...newChat, createdAt } }),
                ...(prepareWorktree ? { prepareWorktree, runSetupScript: true } : {}),
              },
            }),
        createdAt,
        haloSendAt: input.sendAt,
      },
    },
    { reportFailure: false },
  );
}
