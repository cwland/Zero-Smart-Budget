import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { setupTestApp, type TestApp } from "./helpers.js";
import { appLog } from "../src/db/schema.js";
import { buildMcpApp } from "../src/mcp/http.js";
import { APP_VERSION } from "../src/lib/version.js";
import { WrongKeyLimiter } from "../src/lib/wrongKeys.js";

// The MCP port: only POST /mcp and GET /health, a key on every call, nothing else served
let t: TestApp;
let mcp: FastifyInstance;
let logs: string[] = [];
let key = "";
let keyId = 0;
beforeAll(async () => {
  t = await setupTestApp();
  const stream = new Writable({ write: (chunk, _e, done) => (logs.push(chunk.toString()), done()) });
  mcp = await buildMcpApp({ app: t.app, db: t.db, logger: { level: "info", stream }, limiter: new WrongKeyLimiter(1000, 60_000) });
});
afterAll(async () => (await mcp.close(), await t.close()));
beforeEach(async () => {
  await t.reset();
  await t.login();
  const k = (await t.api("POST", "/api/keys", { name: "Claude", access: "edit" })).body;
  key = k.key;
  keyId = k.id;
  logs = [];
});

const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
const rpc = (method: string, params: object = {}) => ({ jsonrpc: "2.0", id: 2, method, params });
const post = (m: FastifyInstance, url: string, payload: object, headers: Record<string, string> = {}, remoteAddress?: string) =>
  m.inject({ method: "POST", url, payload, headers: { ...HEADERS, ...headers }, ...(remoteAddress ? { remoteAddress } : {}) });
const missingKey = "cd_" + "Q".repeat(32);
const logLines = async () => (await t.db.select().from(appLog)).map((l) => `${l.event} | ${l.detail ?? ""}`);

describe("the MCP port", () => {
  it("GET /health answers with the version", async () => {
    const res = await mcp.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, version: APP_VERSION });
  });

  it("serves nothing else: the web app and the API are not here", async () => {
    for (const url of ["/", "/index.html", "/api/months", "/api/health", "/api/keys"]) {
      expect((await mcp.inject({ method: "GET", url, headers: { "x-api-key": key } })).statusCode, url).toBe(404);
    }
    expect((await post(mcp, "/api/transactions", { date: "2026-10-05", merchant: "x", amountCents: 1 }, { "x-api-key": key })).statusCode).toBe(404);
  });

  it("GET and DELETE /mcp are not used (stateless): 405, Allow: POST", async () => {
    for (const method of ["GET", "DELETE"] as const) {
      const res = await mcp.inject({ method, url: "/mcp", headers: { "x-api-key": key } });
      expect(res.statusCode).toBe(405);
      expect(res.headers.allow).toBe("POST");
    }
  });

  it("no key, a malformed key, an unknown key, a revoked key: 401 with WWW-Authenticate", async () => {
    await t.api("POST", "/api/keys", { name: "Old" });
    const old = (await t.api("POST", "/api/keys", { name: "Gone" })).body;
    expect((await t.api("DELETE", `/api/keys/${old.id}`)).status).toBe(204);
    for (const headers of [{}, { "x-api-key": "nope" }, { "x-api-key": missingKey }, { "x-api-key": old.key }] as Record<string, string>[]) {
      const res = await post(mcp, "/mcp", INIT, headers);
      expect(res.statusCode, JSON.stringify(headers)).toBe(401);
      expect(res.headers["www-authenticate"]).toMatch(/Bearer realm="Zero Smart Budget"/);
    }
  });

  it("a refused key goes in the app log with only its first characters", async () => {
    await post(mcp, "/mcp", INIT, { "x-api-key": missingKey });
    const lines = (await logLines()).join("\n");
    expect(lines).toMatch(/Refused MCP request/);
    expect(lines).toContain(missingKey.slice(0, 6));
    expect(lines).not.toContain(missingKey);
  });

  it("with API keys turned off in Settings, a valid key is refused (403) and logged", async () => {
    expect((await t.api("PUT", "/api/settings/features", { apiKeys: false })).status).toBe(200);
    const res = await post(mcp, "/mcp", INIT, { "x-api-key": key });
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res.json())).toContain("API keys are turned off in Settings");
    expect((await logLines()).some((l) => /API keys are turned off/.test(l) && /Refused MCP request/.test(l))).toBe(true);
  });

  it("the key works as Bearer, X-API-Key and ?key=, for initialize, tools/list and tools/call", async () => {
    for (const [url, headers] of [
      ["/mcp", { authorization: `Bearer ${key}` }],
      ["/mcp", { "x-api-key": key }],
      [`/mcp?key=${key}`, {}],
    ] as const) {
      const init = await post(mcp, url, INIT, headers);
      expect(init.statusCode, url).toBe(200);
      expect(init.json().result.serverInfo.name).toBe("zero-smart-budget");
      const list = await post(mcp, url, rpc("tools/list"), headers);
      expect(list.statusCode).toBe(200);
      expect(list.json().result.tools.map((x: { name: string }) => x.name)).toContain("list_months");
      const call = await post(mcp, url, rpc("tools/call", { name: "list_months", arguments: {} }), headers);
      expect(call.statusCode).toBe(200);
      expect(call.json().result.isError ?? false, JSON.stringify(call.json())).toBe(false);
    }
  });

  it("a tool call marks the key as used", async () => {
    await post(mcp, "/mcp", rpc("tools/call", { name: "list_months", arguments: {} }), { "x-api-key": key });
    const listed = (await t.api("GET", "/api/keys")).body.find((k: { id: number }) => k.id === keyId);
    expect(listed.lastUsedAt).not.toBeNull();
  });

  it("?key= never shows up in the request log", async () => {
    await post(mcp, `/mcp?key=${key}`, INIT);
    await post(mcp, `/mcp?key=${missingKey}`, INIT);
    const all = logs.join("\n");
    expect(all).toContain("key=[hidden]");
    expect(all).not.toContain(key);
    expect(all).not.toContain(missingKey);
  });
});

describe("wrong keys are limited per address", () => {
  let mcp2: FastifyInstance;
  beforeAll(async () => (mcp2 = await buildMcpApp({ app: t.app, db: t.db, limiter: new WrongKeyLimiter(10, 60_000) })));
  afterAll(async () => mcp2.close());

  it("the 11th wrong key from one address gets 429, with one warning and no line per try after that", async () => {
    for (let i = 0; i < 10; i++) expect((await post(mcp2, "/mcp", INIT, { "x-api-key": missingKey }, "10.9.9.9")).statusCode).toBe(401);
    for (let i = 0; i < 5; i++) expect((await post(mcp2, "/mcp", INIT, { "x-api-key": missingKey }, "10.9.9.9")).statusCode).toBe(429);
    const lines = await logLines();
    expect(lines.filter((l) => /Refused MCP request/.test(l)).length).toBe(10);
    expect(lines.filter((l) => /Too many wrong API keys/.test(l)).length).toBe(1);
    // a valid key from the same address still works
    expect((await post(mcp2, "/mcp", INIT, { "x-api-key": key }, "10.9.9.9")).statusCode).toBe(200);
  });
});
