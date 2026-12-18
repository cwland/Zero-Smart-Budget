import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { setupTestApp, type TestApp } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { passkeyChallengeCount } from "../src/routes/passkeys.js";

let t: TestApp;
beforeAll(async () => (t = await setupTestApp()));
afterAll(async () => t.close());
beforeEach(async () => (await t.reset(), await t.login()));

// The owner invites someone; returns their login token (the owner stays signed in)
async function join(role: "admin" | "user", username: string, email = `${username}@example.com`) {
  const owner = t.getToken();
  const inv = await t.api("POST", "/api/users/invites", { name: username, email, role });
  t.setToken("");
  const res = await t.api("POST", "/api/auth/invite/accept", { token: inv.body.token, username, password: "password456" });
  t.setToken(owner);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.token as string;
}
async function as<T>(token: string, fn: () => Promise<T>) {
  const owner = t.getToken();
  t.setToken(token);
  try {
    return await fn();
  } finally {
    t.setToken(owner);
  }
}

describe("each email address belongs to one person", () => {
  it("someone can't take another person's email address, in any capitalization", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    const jess = await join("user", "jess");
    const r = await as(jess, () => t.api("PATCH", "/api/profile", { email: "Cory@Example.com" }));
    expect(r.status).toBe(409);
    expect((await as(jess, () => t.api("GET", "/api/auth/me"))).body.user.email).toBe("jess@example.com");
  });

  it("a username can't be someone else's email address", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    const jess = await join("user", "jess");
    expect((await as(jess, () => t.api("PATCH", "/api/profile", { username: "cory@example.com" }))).status).toBe(409);
  });

  it("joining with an invite can't use someone else's email address", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    const inv = await t.api("POST", "/api/users/invites", { name: "Jess", email: "jess@example.com", role: "user" });
    const owner = t.getToken();
    t.setToken("");
    const r = await t.api("POST", "/api/auth/invite/accept", { token: inv.body.token, username: "jess", password: "password456", email: "CORY@example.com" });
    t.setToken(owner);
    expect(r.status).toBe(409);
  });
});

describe("one-time tokens stay out of the request log", () => {
  it("an invite token in the address is hidden", async () => {
    const lines: string[] = [];
    const stream = new Writable({ write: (c, _e, done) => (lines.push(c.toString()), done()) });
    const app = buildApp({ db: t.db, jwtSecret: "x".repeat(32), logger: { level: "info", stream } });
    await app.inject({ method: "GET", url: "/api/auth/invite?token=SECRETINVITETOKEN123" });
    await app.close();
    const all = lines.join("\n");
    expect(all).toContain("token=[hidden]");
    expect(all).not.toContain("SECRETINVITETOKEN123");
  });
});

describe("the development reset", () => {
  it("only the owner can use it (an admin can't wipe the accounts and set up a new owner)", async () => {
    const alex = await join("admin", "alex");
    expect((await as(alex, () => t.api("POST", "/api/dev/reset", { scope: "everything" }))).status).toBe(403);
    expect((await t.api("GET", "/api/auth/me")).status).toBe(200); // the owner is still here
  });
});

describe("every route needs a login unless it's meant to be public", () => {
  const PUBLIC = new Set(["/api/health", "/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/auth/forgot", "/api/auth/reset", "/api/auth/invite", "/api/auth/invite/accept", "/api/auth/passkey/login/options", "/api/auth/passkey/login/verify", "/api/auth/oauth/start", "/api/auth/oauth/callback", "/api/auth/oauth/finish"]);
  it("no credentials: 401 on every other route and method, HEAD included", async () => {
    const tree = t.app.printRoutes({ commonPrefix: false });
    const routes = [...tree.matchAll(/(\/api\/\S*) \(([^)]+)\)/g)].flatMap((m) => m[2].split(", ").map((method) => ({ path: m[1], method })));
    expect(routes.length).toBeGreaterThan(80);
    for (const r of routes) {
      if (PUBLIC.has(r.path)) continue;
      const url = r.path.replace(/:(\w+)/g, (_m, p: string) => (p === "year" ? "2026" : p === "month" ? "10" : p === "name" ? "x.json" : "1"));
      const res = await t.app.inject({ method: r.method as "GET", url, payload: r.method === "GET" || r.method === "HEAD" ? undefined : {} });
      expect(res.statusCode, `${r.method} ${r.path}`).toBe(401);
    }
  });
});

describe("in-memory lists stay small", () => {
  it("passkey sign-in challenges are capped", async () => {
    for (let i = 0; i < 1200; i++) await t.app.inject({ method: "POST", url: "/api/auth/passkey/login/options", headers: { origin: "http://localhost:5173" }, remoteAddress: `10.2.${i >> 8}.${i & 255}` });
    expect(passkeyChallengeCount()).toBeLessThanOrEqual(1000);
  });
});
