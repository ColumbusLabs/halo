import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ComposerDraft } from "../../state/use-composer-drafts";

export function cloudDraftText(draft: Pick<ComposerDraft, "text" | "context" | "attachments">) {
  // A context chip can still be in the text while its attachment is being imported.
  return draft.attachments.length ||
    draft.context?.records.length ||
    draft.text.includes("t3-context:")
    ? null
    : draft.text;
}

export function cloudHost(
  enabled: readonly { environmentId: EnvironmentId; connectionState: string }[],
  requested: EnvironmentId | undefined,
) {
  if (requested)
    return enabled.find((host) => host.environmentId === requested)?.environmentId ?? null;
  return (
    enabled.find((host) => host.connectionState === "connected")?.environmentId ??
    enabled[0]?.environmentId ??
    null
  );
}

export function cloudProvider(
  providers: readonly { instanceId: ProviderInstanceId }[],
  preferred: ProviderInstanceId | null | undefined,
  text: string,
  hasImages = false,
) {
  const match = providers.find((provider) => provider.instanceId === preferred);
  // An empty composer can adopt the only available account. Never redirect a written prompt.
  return (
    match?.instanceId ??
    (!text.trim() && !hasImages && providers.length === 1 ? providers[0]?.instanceId : undefined)
  );
}
