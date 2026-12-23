import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

/**
 * Hides noisy MCP sign-in and Codex MCP startup-failure notices from chat,
 * matching Halo mobile (`apps/mobile/src/lib/threadActivity.ts`).
 */
export function isHaloHiddenSystemNotice(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "system_notice" &&
    (item.mcpSignIn !== undefined ||
      (item.nativeItemRef?.driver === "codex" &&
        item.nativeItemRef.nativeId?.startsWith("mcp-startup-failed:") === true))
  );
}
