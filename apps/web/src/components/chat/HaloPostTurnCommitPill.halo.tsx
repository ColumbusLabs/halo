import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type OrchestrationV2Run,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { CloudUploadIcon, GitCommitIcon } from "lucide-react";
import { memo, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { useGitStackedAction } from "~/state/sourceControlActions";
import { vcsActionManager, vcsEnvironment } from "~/state/vcs";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";
import {
  haloPostTurnCommit,
  latestCompletedRunAt,
  type HaloPostTurnCommitState,
  type HaloPostTurnCommitTimestamp,
} from "./haloPostTurnCommit.halo";

export interface HaloPostTurnCommitPillProps {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly gitCwd: string | null;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly busy: boolean;
}

export const HaloPostTurnCommitPill = memo(function HaloPostTurnCommitPill(
  props: HaloPostTurnCommitPillProps,
) {
  const completedAt = latestCompletedRunAt(props.runs);
  if (!props.enabled || !props.gitCwd || !props.threadId || !completedAt) return null;
  return (
    <HaloPostTurnCommitPillActive
      environmentId={props.environmentId}
      threadId={props.threadId}
      projectId={props.projectId}
      gitCwd={props.gitCwd}
      completedAt={completedAt}
      busy={props.busy}
    />
  );
});

function HaloPostTurnCommitPillActive({
  environmentId,
  threadId,
  projectId,
  gitCwd,
  completedAt,
  busy,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly gitCwd: string;
  readonly completedAt: HaloPostTurnCommitTimestamp;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const scope = { environmentId, cwd: gitCwd };
  const statusResult = useAtomValue(
    vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } }),
  );
  const status = AsyncResult.getOrElse(statusResult, () => null);
  const vcsActionState = useAtomValue(vcsActionManager.stateAtom(scope));
  const runStackedAction = useGitStackedAction(scope);
  const [confirming, setConfirming] = useState<HaloPostTurnCommitState | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const running = submitting || vcsActionState.isRunning;
  const state = haloPostTurnCommit({
    status,
    completedAt,
    busy: busy || running,
    canWrite,
  });

  const execute = async (target: HaloPostTurnCommitState) => {
    if (running) return;
    setConfirming(null);
    setSubmitting(true);
    const result = await runStackedAction.run({
      actionId: randomUUID(),
      action: target.action,
      expectedBranch: target.expectedBranch,
      threadId,
      ...(projectId ? { projectId } : {}),
    });
    setSubmitting(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Action failed`,
        description:
          (error instanceof Error ? thrownErrorMessage(error, messages) : null) ??
          gt`Could not complete the git action.`,
      });
    }
  };

  if (!state && !submitting) return null;

  const activeAction = state?.action ?? "commit_push";
  const label = submitting
    ? activeAction === "commit_push"
      ? gt`Committing & pushing…`
      : gt`Pushing…`
    : activeAction === "commit_push"
      ? gt`Commit & push`
      : gt`Push`;

  return (
    <>
      <ComposerBanner.Root
        density="comfortable"
        width="content"
        data-halo-post-turn-commit-pill="true"
        className="ms-auto [&+[data-composer-shoulder-tab]]:ms-0"
      >
        <ComposerBanner.Row
          render={<button type="button" disabled={running} />}
          aria-label={label}
          className="text-muted-foreground transition-colors duration-200 hover:text-foreground disabled:opacity-64"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!state || running) return;
            if (state.confirm) {
              setConfirming(state);
              return;
            }
            void execute(state);
          }}
        >
          <ComposerBanner.Icon>
            {submitting ? (
              <Spinner size="xs" />
            ) : activeAction === "commit_push" ? (
              <GitCommitIcon />
            ) : (
              <CloudUploadIcon />
            )}
          </ComposerBanner.Icon>
          <ComposerBanner.Content>{label}</ComposerBanner.Content>
        </ComposerBanner.Row>
      </ComposerBanner.Root>

      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {confirming?.action === "commit_push"
                ? gt`Commit and push to ${{ branch: confirming.expectedBranch }}?`
                : gt`Push to ${{ branch: confirming?.expectedBranch ?? "" }}?`}
            </DialogTitle>
            <DialogDescription>{gt`This pushes directly to the default branch.`}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
              {gt`Cancel`}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (confirming) void execute(confirming);
              }}
            >
              {confirming?.action === "commit_push" ? gt`Commit & push` : gt`Push`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
