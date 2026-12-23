import { directFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import {
  isDirectUploadConnection,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";

import { appAtomRegistry } from "./atom-registry";
import { environmentSession } from "./session";

type FileCapability = ExecutionEnvironmentCapabilities["fileAttachments"];

export function isDirectFileUploadRoute(
  capability: FileCapability,
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
): boolean {
  return (
    !!capability &&
    capability.maxUploadBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES &&
    isDirectUploadConnection(connection, capability.tailscalePeer)
  );
}

export function isCurrentUploadOrigin(environmentId: EnvironmentId, url: string): boolean {
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (Option.isNone(connection)) return false;
  try {
    const target = new URL(url);
    return (
      (target.protocol === "https:" || target.protocol === "http:") &&
      !target.username &&
      !target.password &&
      !target.hash &&
      target.origin === new URL(connection.value.httpBaseUrl).origin
    );
  } catch {
    return false;
  }
}

const idleConnection = Atom.make(Option.none());

function uploadConnectionAtom(environmentId: EnvironmentId | null, capability: FileCapability) {
  return environmentId &&
    capability &&
    capability.maxUploadBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES
    ? environmentSession.preparedConnectionValueAtom(environmentId)
    : idleConnection;
}

export function readDirectFileUploadRoute(
  environmentId: EnvironmentId,
  capability: FileCapability,
): boolean {
  const connection = appAtomRegistry.get(uploadConnectionAtom(environmentId, capability));
  return isDirectFileUploadRoute(capability, Option.getOrNull(connection));
}

export function useDirectFileUploadRoute(
  environmentId: EnvironmentId | null,
  capability: FileCapability,
) {
  const connection = useAtomValue(uploadConnectionAtom(environmentId, capability));
  return isDirectFileUploadRoute(capability, Option.getOrNull(connection));
}

export async function readFileUploadBytes(environmentId: EnvironmentId) {
  const { serverEnvironment } = await import("./server");
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const capability = config?.environment.capabilities.fileAttachments;
  return capability
    ? directFileAttachmentUploadBytes(
        capability.maxUploadBytes,
        readDirectFileUploadRoute(environmentId, capability),
      )
    : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
}
