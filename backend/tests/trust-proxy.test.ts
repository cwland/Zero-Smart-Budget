import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestApp, type TestApp } from "./helpers.js";

// Who counts as a proxy decides req.ip, and req.ip decides the login lockout and the sign-in history.
// Only the machine itself and Docker's networks (where Nginx Proxy Manager sits) are trusted; any other
// device's X-Forwarded-For is ignored, so it can't dodge the lockout by making up an address each time.
let t: TestApp;
beforeAll(async () => (t = await setupTestApp()));
afterAll(async () => t.close());
beforeEach(async () => t.reset());

const login = (remoteAddress: string, xff?: string) =>
  t.app.inject({ method: "POST", url: "/api/auth/login", remoteAddress, payload: { username: "cory", password: "wrong-password" }, headers: xff ? { "x-forwarded-for": xff } : {} });

describe("trusted proxies", () => {
  it("a LAN device that sends a new X-Forwarded-For each time is still locked out after 5 tries", async () => {
    for (let i = 1; i <= 5; i++) expect((await login("192.168.50.20", `1.2.3.${i}`)).statusCode).toBe(401);
    expect((await login("192.168.50.20", "1.2.3.99")).statusCode).toBe(429);
  });

  it("the same for a 10.x device", async () => {
    for (let i = 1; i <= 5; i++) await login("10.0.0.7", `9.9.9.${i}`);
    expect((await login("10.0.0.7", "9.9.9.99")).statusCode).toBe(429);
  });

  it("behind the proxy on Docker's network, each visitor is counted on their own", async () => {
    for (let i = 0; i < 5; i++) await login("172.17.0.5", "192.168.50.30");
    expect((await login("172.17.0.5", "192.168.50.30")).statusCode).toBe(429);
    expect((await login("172.17.0.5", "192.168.50.31")).statusCode).toBe(401); // someone else, not locked out
  });
});
