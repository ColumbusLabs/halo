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
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { CodexCloudSendInput, CodexCloudSummary, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAppForeground } from "../../lib/appState";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig } from "../../state/entities";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";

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
  const retry = useRef<{ key: string; commandId: string } | null>(null);
  const blocked =
    host?.connectionState !== "connected"
      ? gt`Reconnect to make changes.`
      : !config
        ? gt`Loading…`
        : !config.haloCodexCloud
          ? gt`Codex Cloud is unavailable on this server.`
          : null;

  async function run(request: () => Promise<AtomCommandResult<CodexCloudSummary, unknown>>) {
    if (pending.current || blocked) return null;
    pending.current = true;
    setBusy(true);
    setError(null);
    const result = await request().finally(() => {
      pending.current = false;
      setBusy(false);
    });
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
    error,
    setError,
    canSend,
    canArchive,
    canStop,
    submit: async (input: Omit<CodexCloudSendInput, "commandId">) => {
      if (!environmentId || !canSend || !input.text.trim() || pending.current) return null;
      const key = codexCloudSendKey(environmentId, input);
      if (retry.current?.key !== key) retry.current = { key, commandId: uuidv4() };
      const { commandId } = retry.current;
      const result = await run(() => send({ environmentId, input: { ...input, commandId } }));
      if (result) retry.current = null;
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
