import { EnvironmentId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

/** The model whose usage the last opened chat's header showed, so the Chats header can match it. */
const LastOpenedChatModel = Schema.Struct({
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type LastOpenedChatModel = typeof LastOpenedChatModel.Type;

const isLastOpenedChatModel = Schema.is(LastOpenedChatModel);

export function sanitizeLastOpenedChatModel(parsed: { readonly lastOpenedChatModel?: unknown }): {
  readonly lastOpenedChatModel?: LastOpenedChatModel;
} {
  const { lastOpenedChatModel } = parsed;
  return isLastOpenedChatModel(lastOpenedChatModel) ? { lastOpenedChatModel } : {};
}
