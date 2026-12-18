import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestApp, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => (t = await setupTestApp()));
afterAll(async () => t.close());
beforeEach(async () => (await t.reset(), await t.login()));

const timed = async (username: string, ip: string) => {
  const start = performance.now();
  const r = await t.app.inject({ method: "POST", url: "/api/auth/login", remoteAddress: ip, payload: { username, password: "wrong-password" } });
  expect(r.statusCode).toBe(401);
  return performance.now() - start;
};

describe("sign-in doesn't reveal which usernames exist", () => {
  it("an unknown username takes about as long as a wrong password", async () => {
    const wrong = await timed("cory", "10.3.0.1");
    const unknown = await timed("nobody-here", "10.3.0.2");
    expect(unknown).toBeGreaterThan(wrong * 0.5);
  });
});

describe("reset emails", () => {
  it("someone asking for other accounts' resets doesn't use up the owner's", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    t.setToken("");
    for (let i = 0; i < 6; i++) await t.app.inject({ method: "POST", url: "/api/auth/forgot", payload: { who: `stranger${i}@example.com` }, remoteAddress: "10.4.0.1" });
    const r = await t.app.inject({ method: "POST", url: "/api/auth/forgot", payload: { who: "cory" }, remoteAddress: "10.4.0.2" });
    expect(r.statusCode).toBe(200);
    expect(t.sent.some((m) => m.to === "cory@example.com")).toBe(true);
  });

  it("one account still gets at most one email a minute", async () => {
    await t.api("PATCH", "/api/profile", { email: "cory@example.com" });
    t.setToken("");
    expect((await t.api("POST", "/api/auth/forgot", { who: "cory" })).status).toBe(200);
    expect((await t.api("POST", "/api/auth/forgot", { who: "cory" })).status).toBe(429);
    expect(t.sent).toHaveLength(1);
  });
});
