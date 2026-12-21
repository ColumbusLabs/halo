import type { McpServerConfig, McpSetServersResult, Query } from "@anthropic-ai/claude-agent-sdk";

export const HALO_MCP_CONNECT_TIMEOUT_MS = 8_000;

export function withHaloMcpConnectTimeout(
  environment: NodeJS.ProcessEnv,
  mcpServers: Record<string, McpServerConfig> | undefined,
  t3Server: string,
): NodeJS.ProcessEnv {
  const hasUserServers = Object.keys(mcpServers ?? {}).some((name) => name !== t3Server);
  if (!hasUserServers || environment.MCP_TIMEOUT !== undefined) return environment;
  return { ...environment, MCP_TIMEOUT: String(HALO_MCP_CONNECT_TIMEOUT_MS) };
}

export async function haloRegisterClaudeMcpServers(
  query: Pick<Query, "setMcpServers" | "reconnectMcpServer">,
  servers: Record<string, McpServerConfig>,
  t3Server: string,
): Promise<{ failed: string[]; timedOut: string[] }> {
  // Newer CLIs send error_codes, which the SDK's result type leaves out.
  const result: McpSetServersResult & { readonly error_codes?: Record<string, string> } =
    await query.setMcpServers(servers);
  let failed = Object.keys(result.errors);
  // MCP_TIMEOUT cuts T3's own server short too, and setting servers again skips a failed one.
  if (failed.includes(t3Server)) {
    const reconnected = await query.reconnectMcpServer(t3Server).then(
      () => true,
      () => false,
    );
    if (reconnected) failed = failed.filter((name) => name !== t3Server);
  }
  const timedOut = failed.filter(
    (name) => name !== t3Server && result.error_codes?.[name] === "CONNECT_TIMEOUT",
  );
  return { failed, timedOut };
}

export function haloSkippedMcpNotice(servers: ReadonlyArray<string>): string {
  const skipped =
    servers.length === 1
      ? `the ${servers[0]} MCP server because it didn't respond in time`
      : `these MCP servers because they didn't respond in time: ${servers.join(", ")}`;
  return `Claude started without ${skipped}. It will try again the next time this chat's session starts.`;
}
