import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Db } from "../db/index.js";
import { findApiKey } from "../lib/apiKeyLookup.js";
import { logEvent } from "../lib/appLog.js";
import { isOn } from "../lib/features.js";
import { redactUrl } from "../lib/redact.js";
import { trustProxy } from "../lib/trustProxy.js";
import { APP_VERSION } from "../lib/version.js";
import { WrongKeyLimiter } from "../lib/wrongKeys.js";
import { buildMcpServer, type McpKey } from "./tools.js";

// The MCP port (README: MCP server for AI assistants): only POST /mcp and GET /health. Nothing else is served
// here, so this one port can be published to the internet without the web app or the rest of the API.
// Each tool runs a REST route of the main app with the caller's key, so the key's level decides everything.

interface Options {
  app: FastifyInstance; // the main app: tools call its routes
  db: Db;
  logger?: boolean | Record<string, unknown>;
  limiter?: WrongKeyLimiter; // wrong keys per address (default: 10 in 15 minutes)
}

const NEEDS_KEY = "An API key is needed: Authorization: Bearer cd_…, X-API-Key: cd_…, or ?key=cd_… in the address";
const KEYS_OFF = "API keys are turned off in Settings";

/** The key as sent: X-API-Key, else Authorization: Bearer, else ?key= (for clients that only take an address). */
function keyFrom(req: FastifyRequest): string | null {
  const x = req.headers["x-api-key"];
  if (typeof x === "string" && x.trim()) return x.trim();
  const auth = req.headers.authorization;
  const bearer = auth ? /^bearer\s+(.+)$/i.exec(auth.trim()) : null; // the scheme is case-insensitive (RFC 7235)
  if (bearer) return bearer[1].trim() || null;
  const q = (req.query as Record<string, unknown>).key;
  return typeof q === "string" && q.trim() ? q.trim() : null;
}

const rpcError = (reply: FastifyReply, status: number, message: string) => reply.status(status).send({ jsonrpc: "2.0", error: { code: -32001, message }, id: null });

export async function buildMcpApp({ app, db, logger = false, limiter = new WrongKeyLimiter() }: Options): Promise<FastifyInstance> {
  const log = logger
    ? { ...(typeof logger === "object" ? logger : {}), serializers: { req: (req: { method: string; url: string; ip?: string }) => ({ method: req.method, url: redactUrl(req.url), remoteAddress: req.ip }) } }
    : false;
  const mcp = Fastify({ logger: log, trustProxy: trustProxy() });

  mcp.get("/health", async () => ({ ok: true, version: APP_VERSION }));

  // The caller's key, or why not. Refusals go in the app log with only the key's first characters, until an
  // address is over the wrong-key limit: then one warning and 429s, so a flood can't fill the app log.
  async function checkKey(req: FastifyRequest): Promise<McpKey | { status: 401 | 403 | 429; message: string }> {
    const value = keyFrom(req);
    if (!value) return { status: 401, message: NEEDS_KEY };
    const found = await findApiKey(db, value);
    if (found) {
      if (!(await isOn(db, "apiKeys"))) {
        await logEvent(db, { category: "api", level: "warning", source: `API key "${found.name}"`, event: "Refused MCP request: API keys are turned off", detail: "Turn them back on in Settings › API keys" });
        return { status: 403, message: KEYS_OFF };
      }
      return { value, name: found.name, access: found.access };
    }
    const r = limiter.failed(req.ip, Date.now());
    if (r.over) {
      if (r.justOver) await logEvent(db, { category: "api", level: "warning", source: "MCP server", event: "Too many wrong API keys from one address", detail: `${req.ip}: wrong keys answered 429 for a while (valid keys still work)` });
      return { status: 429, message: `Too many tries. Wait ${Math.ceil(r.waitMs / 1000)} seconds and try again.` };
    }
    await logEvent(db, { category: "api", level: "warning", source: req.ip, event: "Refused MCP request: unknown API key", detail: `The key started with ${value.slice(0, 6)}…` });
    return { status: 401, message: NEEDS_KEY };
  }

  mcp.post("/mcp", async (req, reply) => {
    const key = await checkKey(req);
    if ("status" in key) {
      if (key.status === 401) reply.header("www-authenticate", 'Bearer realm="Zero Smart Budget"');
      return rpcError(reply, key.status, key.message);
    }
    // Stateless: a fresh server and transport for each request
    const server = buildMcpServer(app, key);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });

  const notUsed = async (_req: FastifyRequest, reply: FastifyReply) => reply.status(405).header("allow", "POST").send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this server is stateless, use POST" }, id: null });
  mcp.get("/mcp", notUsed);
  mcp.delete("/mcp", notUsed);

  mcp.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: "Not found" }));
  await mcp.ready();
  return mcp;
}
