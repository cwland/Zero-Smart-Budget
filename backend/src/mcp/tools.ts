import type { FastifyInstance } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { KeyAccess } from "../lib/keyAccess.js";
import { APP_VERSION } from "../lib/version.js";

// The MCP server for one API key. Each tool runs one REST route of the main app with that key, so the route's
// checks, the key's level (lib/keyAccess.ts) and error messages work exactly as for the API.
// Tool inputs only describe the route's inputs for the assistant; the route itself does the real checking.

export interface McpKey {
  value: string; // the key itself, passed on to the REST routes
  name: string;
  access: KeyAccess;
}

type Level = "read" | "add" | "edit";
type Method = "GET" | "POST" | "PUT" | "PATCH";
interface Tool {
  method: Method;
  path: string; // as the route is registered ("/api/months/:year/:month"); :params come from the tool's arguments
  level: Level;
  title: string;
  description: string;
  input: z.ZodRawShape;
}

const TOOLS: Record<string, Tool> = {
  list_months: { method: "GET", path: "/api/months", level: "read", title: "List months", description: "The budget months that exist, with their ids.", input: {} },
};

/** Each tool's route and level (tests check every one is allowed for its level). */
export const TOOL_ROUTES: Record<string, { method: Method; path: string; level: Level }> = Object.fromEntries(
  Object.entries(TOOLS).map(([name, t]) => [name, { method: t.method, path: t.path, level: t.level }])
);

const LEVELS_FOR: Record<KeyAccess, Level[]> = { read: ["read"], add: ["add"], read_add: ["read", "add"], edit: ["read", "add", "edit"] };

/** The tools a key with this access sees. */
export function toolsFor(access: KeyAccess): string[] {
  return Object.entries(TOOLS)
    .filter(([, t]) => LEVELS_FOR[access].includes(t.level))
    .map(([name]) => name);
}

const INSTRUCTIONS = `Zero Smart Budget: a zero-based budget.`;

export function buildMcpServer(app: FastifyInstance, key: McpKey): McpServer {
  const server = new McpServer({ name: "zero-smart-budget", version: APP_VERSION }, { instructions: INSTRUCTIONS });

  // One REST call with this key; the answer goes back as JSON text, an error status as a tool error with the API's message
  async function call(method: Method, url: string, payload?: Record<string, unknown>) {
    const res = await app.inject({ method, url, payload, headers: { "x-api-key": key.value } });
    const text = res.body || "{}";
    if (res.statusCode < 400) return { content: [{ type: "text" as const, text }] };
    let message = `HTTP ${res.statusCode}`;
    try {
      const body = JSON.parse(text);
      if (body.error) message = body.error;
      if (Array.isArray(body.details) && body.details.length) message += ": " + body.details.map((d: { path: string; message: string }) => (d.path ? `${d.path}: ${d.message}` : d.message)).join("; ");
    } catch {
      /* not JSON */
    }
    return { isError: true, content: [{ type: "text" as const, text: message }] };
  }

  for (const name of toolsFor(key.access)) {
    const tool = TOOLS[name];
    const input = tool.method === "GET" ? tool.input : z.strictObject(tool.input);
    server.registerTool(name, { title: tool.title, description: tool.description, inputSchema: input, annotations: { readOnlyHint: tool.method === "GET" } }, async (args: Record<string, unknown>) => {
      const rest: Record<string, unknown> = { ...args };
      // :params from the arguments, then the rest as the query (GET) or the body
      const path = tool.path.replace(/:(\w+)/g, (_m, p: string) => {
        const v = rest[p];
        delete rest[p];
        return encodeURIComponent(String(v));
      });
      if (tool.method === "GET") {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
        const qs = q.toString();
        return call("GET", qs ? `${path}?${qs}` : path);
      }
      return call(tool.method, path, rest);
    });
  }
  return server;
}
