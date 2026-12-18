import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestApp, type TestApp } from "./helpers.js";

// The login check must follow the route Fastify actually runs, not the raw address:
// percent-encoded paths (/%61pi/... = /api/...) are decoded before routing.
let t: TestApp;
beforeAll(async () => (t = await setupTestApp()));
afterAll(async () => t.close());
beforeEach(async () => (await t.reset(), await t.login()));

const tricks = (path: string) => [
  path.replace("/api/", "/%61pi/"),
  path.replace("/api/", "/%61%70%69/"),
  path.replace("/api/", "/a%70i/"),
  path.replace(/\/api\/(\w)/, (_m, c: string) => `/api/%${c.charCodeAt(0).toString(16)}`),
];

describe("encoded addresses don't skip the login check", () => {
  for (const path of ["/api/export", "/api/months", "/api/transactions", "/api/backups", "/api/logs", "/api/accounts", "/api/funds", "/api/keys", "/api/settings/email"]) {
    it(`GET ${path} needs a login however it's spelled`, async () => {
      for (const url of [path, ...tricks(path)]) {
        const r = await t.app.inject({ method: "GET", url });
        expect(r.statusCode, url).toBe(401);
      }
    });
  }

  it("writes too: an encoded POST /api/transactions without a login adds nothing", async () => {
    const r = await t.app.inject({ method: "POST", url: "/%61pi/transactions", payload: { date: "2026-10-05", merchant: "x", amountCents: 1 } });
    expect(r.statusCode).toBe(401);
    expect((await t.api("GET", "/api/transactions?q=x")).body).toEqual([]);
  });

  it("an encoded address still can't get past a key's access or a user's role", async () => {
    const key = (await t.api("POST", "/api/keys", { name: "r", access: "read" })).body.key;
    const r = await t.app.inject({ method: "POST", url: "/%61pi/transactions", headers: { "x-api-key": key }, payload: { date: "2026-10-05", merchant: "x", amountCents: 1 } });
    expect(r.statusCode).toBe(403);
  });

  it("public routes stay public", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: "/%61pi/health" })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: "/api/auth/status" })).statusCode).toBe(200);
  });
});
