import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { setupTestApp, type TestApp } from "./helpers.js";
import { buildMcpApp } from "../src/mcp/http.js";
import { WrongKeyLimiter } from "../src/lib/wrongKeys.js";

let t: TestApp;
beforeAll(async () => (t = await setupTestApp()));
afterAll(async () => t.close());
beforeEach(async () => (await t.reset(), await t.login()));

const linkToken = (text: string) => /#\/reset\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1];

describe("security headers", () => {
  it("every response says: no framing, no type sniffing, no referrer", async () => {
    for (const r of [await t.app.inject({ method: "GET", url: "/api/health" }), await t.app.inject({ method: "GET", url: "/api/months" })]) {
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
    }
  });
});

describe("one-time links can only be used once, even at the same moment", () => {
  it("a reset link used twice at once resets the password once", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    t.setToken("");
    await t.api("POST", "/api/auth/forgot", {});
    const token = linkToken(t.sent[0].text)!;
    const tries = await Promise.all([1, 2, 3].map((i) => t.app.inject({ method: "POST", url: "/api/auth/reset", payload: { token, newPassword: `newpassword${i}` }, remoteAddress: `10.0.0.${i}` })));
    expect(tries.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });

  it("an invite accepted twice at once makes one account", async () => {
    const inv = (await t.api("POST", "/api/users/invites", { name: "Jess", email: "jess@example.com", role: "user" })).body;
    const tries = await Promise.all(["jess", "jess2", "jess3"].map((username, i) => t.app.inject({ method: "POST", url: "/api/auth/invite/accept", payload: { token: inv.token, username, password: "password456" }, remoteAddress: `10.0.1.${i}` })));
    expect(tries.filter((r) => r.statusCode === 200)).toHaveLength(1);
    const [{ n }] = (await t.db.execute(sql`select count(*)::int as n from users where role = 'user'`)).rows as { n: number }[];
    expect(n).toBe(1);
  });
});

describe("MCP port", () => {
  it("accepts the Bearer scheme in any letter case", async () => {
    const key = (await t.api("POST", "/api/keys", { name: "c", access: "read" })).body.key;
    const mcp = await buildMcpApp({ app: t.app, db: t.db });
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    for (const scheme of ["bearer", "BEARER", "Bearer"]) {
      const r = await mcp.inject({ method: "POST", url: "/mcp", payload: init, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `${scheme} ${key}` } });
      expect(r.statusCode, scheme).toBe(200);
    }
    await mcp.close();
  });

  it("the wrong-key counter forgets addresses whose window has passed", () => {
    const l = new WrongKeyLimiter(10, 60_000);
    for (let i = 0; i < 5000; i++) l.failed(`10.1.${i >> 8}.${i & 255}`, 0);
    l.failed("10.9.9.9", 60_001);
    expect(l.size()).toBe(1);
  });
});
