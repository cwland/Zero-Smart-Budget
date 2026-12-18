import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestApp, type TestApp } from "./helpers.js";
import { DEFAULT_MCP_PORT, mcpListen } from "../src/lib/mcpConfig.js";
import { redactUrl } from "../src/lib/redact.js";
import { APP_VERSION } from "../src/lib/version.js";
import { WrongKeyLimiter } from "../src/lib/wrongKeys.js";
import { API_KEY_SHAPE, findApiKey } from "../src/lib/apiKeyLookup.js";

describe("MCP port setting", () => {
  it("is on, on 4001, by default", () => {
    expect(DEFAULT_MCP_PORT).toBe(4001);
    expect(mcpListen({})).toEqual({ enabled: true, port: 4001 });
  });
  it("MCP_ENABLED false, no, 0 or off turns it off", () => {
    for (const v of ["false", "No", " 0 ", "off", "OFF"]) expect(mcpListen({ MCP_ENABLED: v }).enabled, v).toBe(false);
    expect(mcpListen({ MCP_ENABLED: "true" }).enabled).toBe(true);
  });
  it("MCP_PORT picks the port and must be a port number", () => {
    expect(mcpListen({ MCP_PORT: "5000" }).port).toBe(5000);
    for (const v of ["0", "70000", "abc", "40.5"]) expect(() => mcpListen({ MCP_PORT: v }), v).toThrow(/MCP_PORT/);
  });
});

describe("redactUrl", () => {
  it("hides keys and tokens in an address", () => {
    expect(redactUrl("/mcp?key=cd_abc&x=1")).toBe("/mcp?key=[hidden]&x=1");
    expect(redactUrl("/mcp?x=1&api_key=cd_abc")).toBe("/mcp?x=1&api_key=[hidden]");
    expect(redactUrl("/mcp?token=abc")).toBe("/mcp?token=[hidden]");
    expect(redactUrl("/mcp")).toBe("/mcp");
  });
});

describe("APP_VERSION", () => {
  it("is the backend package version", () => expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/));
});

describe("WrongKeyLimiter", () => {
  it("allows 10 wrong keys per address, then says over once", () => {
    const l = new WrongKeyLimiter(10, 60_000);
    for (let i = 0; i < 10; i++) expect(l.failed("1.2.3.4", 1000).over).toBe(false);
    expect(l.failed("1.2.3.4", 1000)).toMatchObject({ over: true, justOver: true });
    const again = l.failed("1.2.3.4", 2000);
    expect(again).toMatchObject({ over: true, justOver: false });
    expect(again.waitMs).toBe(59_000);
    expect(l.failed("5.6.7.8", 2000).over).toBe(false); // other addresses aren't affected
  });
  it("starts over once the window has passed", () => {
    const l = new WrongKeyLimiter(1, 60_000);
    l.failed("ip", 0);
    expect(l.failed("ip", 10).over).toBe(true);
    expect(l.failed("ip", 60_001).over).toBe(false);
  });
});

describe("findApiKey", () => {
  let t: TestApp;
  beforeAll(async () => (t = await setupTestApp()));
  afterAll(async () => t.close());
  beforeEach(async () => (await t.reset(), await t.login()));

  it("finds a key by its value, and nothing for a wrong or malformed one", async () => {
    const k = (await t.api("POST", "/api/keys", { name: "Claude", access: "edit" })).body;
    expect(API_KEY_SHAPE.test(k.key)).toBe(true);
    expect(await findApiKey(t.db, k.key)).toEqual({ id: k.id, name: "Claude", access: "edit" });
    expect(await findApiKey(t.db, "nope")).toBeNull();
    expect(await findApiKey(t.db, "cd_" + "Q".repeat(32))).toBeNull();
  });
});
