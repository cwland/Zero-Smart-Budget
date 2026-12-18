// Whether the MCP server for AI assistants listens, and on which port (README: MCP server for AI assistants).
// MCP_ENABLED=false (or no, 0, off) turns it off. In Docker the port inside the container stays 4001 (compose sets
// it) and MCP_HOST_PORT in compose picks the port on the server, so the two never drift apart and turning the
// server off never breaks the compose file. Without Docker, MCP_PORT picks the port.
const OFF = ["false", "no", "0", "off"];
export const DEFAULT_MCP_PORT = 4001;

export function mcpListen(env: Record<string, string | undefined>): { enabled: boolean; port: number } {
  const enabled = !OFF.includes((env.MCP_ENABLED ?? "true").trim().toLowerCase());
  const raw = env.MCP_PORT?.trim();
  const port = raw ? Number(raw) : DEFAULT_MCP_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`MCP_PORT must be a port number (1-65535), not "${raw}"`);
  return { enabled, port };
}
