import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { setupTestApp, type TestApp } from "./helpers.js";
import { buildMcpApp } from "../src/mcp/http.js";
import { TOOL_ROUTES, toolsFor } from "../src/mcp/tools.js";
import { EDIT_ROUTES, keyAllows, type KeyAccess } from "../src/lib/keyAccess.js";

let t: TestApp;
let mcp: FastifyInstance;
beforeAll(async () => {
  t = await setupTestApp();
  mcp = await buildMcpApp({ app: t.app, db: t.db });
});
afterAll(async () => (await mcp.close(), await t.close()));

let month: { id: number };
let group: { id: number };
let item: { id: number; plannedCents: number };
let item2: { id: number };
beforeEach(async () => {
  await t.reset();
  await t.login();
  expect((await t.api("POST", "/api/months/2026/10", { mode: "blank" })).status).toBe(201);
  month = (await t.api("GET", "/api/months/2026/10")).body;
  group = (await t.api("POST", `/api/months/${month.id}/groups`, { name: "Spending" })).body;
  item = (await t.api("POST", `/api/groups/${group.id}/items`, { name: "Food", plannedCents: 100 })).body;
  item2 = (await t.api("POST", `/api/groups/${group.id}/items`, { name: "Gas", plannedCents: 100 })).body;
});

const keyFor = async (access: KeyAccess) => (await t.api("POST", "/api/keys", { name: access, access })).body.key as string;
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
async function rpc(key: string, method: string, params: object = {}) {
  const res = await mcp.inject({ method: "POST", url: "/mcp", payload: { jsonrpc: "2.0", id: 1, method, params }, headers: { ...HEADERS, "x-api-key": key } });
  expect(res.statusCode).toBe(200);
  return res.json();
}
async function tool(key: string, name: string, args: object = {}) {
  const body = await rpc(key, "tools/call", { name, arguments: args });
  if (body.error) return { isError: true, text: body.error.message as string };
  const r = body.result;
  return { isError: !!r.isError, text: r.content?.[0]?.text as string, json: () => JSON.parse(r.content[0].text) };
}

describe("tool list", () => {
  it("every tool's route is allowed for its level, and every edit route has a tool", () => {
    const keyOf = { read: "read", add: "add", edit: "edit" } as const;
    for (const [name, r] of Object.entries(TOOL_ROUTES)) expect(keyAllows(keyOf[r.level], r.method, r.path), name).toBe(true);
    const routes = new Set(Object.values(TOOL_ROUTES).map((r) => `${r.method} ${r.path}`));
    for (const r of EDIT_ROUTES) expect(routes.has(r), r).toBe(true);
  });

  it("each key level lists exactly its tools", async () => {
    expect(toolsFor("add").sort()).toEqual(["add_transaction", "start_bank_sync"]);
    for (const access of ["read", "add", "read_add", "edit"] as const) {
      const names = (await rpc(await keyFor(access), "tools/list")).result.tools.map((x: { name: string }) => x.name).sort();
      expect(names, access).toEqual(toolsFor(access).sort());
    }
    expect(toolsFor("edit").length).toBe(toolsFor("read_add").length + EDIT_ROUTES.size);
  });

  it("read tools say they're read-only, the rest don't", async () => {
    for (const x of (await rpc(await keyFor("edit"), "tools/list")).result.tools) {
      expect(x.annotations?.readOnlyHint, x.name).toBe(TOOL_ROUTES[x.name].method === "GET");
    }
  });
});

describe("calling tools", () => {
  it("a read key can't call an edit tool by name, and nothing changes", async () => {
    const r = await tool(await keyFor("read"), "update_budget_item", { id: item.id, plannedCents: 1 });
    expect(r.isError).toBe(true);
    expect((await t.api("GET", "/api/months/2026/10")).body.groups[0].items.find((i: { id: number }) => i.id === item.id).plannedCents).toBe(100);
  });

  it("API errors come back as tool errors with the API's message", async () => {
    const r = await tool(await keyFor("edit"), "update_income", { id: 99999, plannedCents: 5 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/not found/i);
  });

  it("get_month reads a month, list_transactions finds a transaction", async () => {
    const k = await keyFor("edit");
    const m = await tool(k, "get_month", { year: 2026, month: 10 });
    expect(m.isError).toBe(false);
    expect(m.json().groups[0].name).toBe("Spending");
    expect((await tool(k, "add_transaction", { date: "2026-10-05", merchant: "Costco", amountCents: 4567 })).isError).toBe(false);
    const list = await tool(k, "list_transactions", { year: 2026, month: 10, q: "costco" });
    expect(list.isError).toBe(false);
    expect(list.text).toContain("Costco");
  });

  it("update_budget_item changes the planned amount and the transfer switch", async () => {
    const r = await tool(await keyFor("edit"), "update_budget_item", { id: item.id, plannedCents: 5000, isTransfer: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.json()).toMatchObject({ plannedCents: 5000, isTransfer: true });
  });

  it("update_budget_item can't move an item to another group", async () => {
    const other = (await t.api("POST", `/api/months/${month.id}/groups`, { name: "Other" })).body;
    const r = await tool(await keyFor("edit"), "update_budget_item", { id: item.id, groupId: other.id });
    expect(r.isError).toBe(true);
    const m = (await t.api("GET", "/api/months/2026/10")).body;
    expect(m.groups.find((g: { id: number }) => g.id === group.id).items.map((i: { id: number }) => i.id)).toContain(item.id);
  });

  it("update_transaction changes only what's given and keeps the splits", async () => {
    const tx = (await t.api("POST", "/api/transactions", { date: "2026-10-05", merchant: "Costco", amountCents: 1000, checkNumber: "1042", note: "old", splits: [{ lineItemId: item.id, amountCents: 600 }, { lineItemId: item2.id, amountCents: 400 }] })).body;
    const r = await tool(await keyFor("edit"), "update_transaction", { id: tx.id, note: "hi" });
    expect(r.isError, r.text).toBe(false);
    const after = (await t.api("GET", `/api/transactions/${tx.id}`)).body;
    expect(after).toMatchObject({ note: "hi", merchant: "Costco", amountCents: 1000, date: "2026-10-05", checkNumber: "1042" });
    expect(after.splits.map((s: { lineItemId: number; amountCents: number }) => [s.lineItemId, s.amountCents])).toEqual([[item.id, 600], [item2.id, 400]]);
  });

  it("update_transaction with splits replaces them", async () => {
    const tx = (await t.api("POST", "/api/transactions", { date: "2026-10-05", merchant: "Costco", amountCents: 1000 })).body;
    const r = await tool(await keyFor("edit"), "update_transaction", { id: tx.id, splits: [{ lineItemId: item.id, amountCents: 1000 }] });
    expect(r.isError, r.text).toBe(false);
    expect((await t.api("GET", `/api/transactions/${tx.id}`)).body.splits.map((s: { lineItemId: number }) => s.lineItemId)).toEqual([item.id]);
  });

  it("add_fund_entry, add_income and start_month work", async () => {
    const k = await keyFor("edit");
    const fund = (await t.api("POST", "/api/funds", { name: "Car" })).body;
    const e = await tool(k, "add_fund_entry", { fundId: fund.id, date: "2026-10-05", amountCents: 2500, description: "Saved" });
    expect(e.isError, e.text).toBe(false);
    expect(e.json().amountCents).toBe(2500);
    const inc = await tool(k, "add_income", { monthId: month.id, name: "Paycheck", plannedCents: 300000 });
    expect(inc.isError, inc.text).toBe(false);
    const s = await tool(k, "start_month", { year: 2026, month: 11, mode: "copy" });
    expect(s.isError, s.text).toBe(false);
    expect((await t.api("GET", "/api/months/2026/11")).body.groups[0].name).toBe("Spending");
  });

  it("an add key can add a transaction but sees no read tools", async () => {
    const k = await keyFor("add");
    expect((await tool(k, "add_transaction", { date: "2026-10-05", merchant: "Costco", amountCents: 100 })).isError).toBe(false);
    expect((await tool(k, "list_months")).isError).toBe(true);
  });

  it("update_transaction works on a transaction whose budget item was deleted (it's unassigned now)", async () => {
    const tx = (await t.api("POST", "/api/transactions", { date: "2026-10-05", merchant: "Costco", amountCents: 1000, splits: [{ lineItemId: item.id, amountCents: 1000 }] })).body;
    expect((await t.api("DELETE", `/api/items/${item.id}`)).status).toBe(204);
    const r = await tool(await keyFor("edit"), "update_transaction", { id: tx.id, note: "check this" });
    expect(r.isError, r.text).toBe(false);
    const after = (await t.api("GET", `/api/transactions/${tx.id}`)).body;
    expect(after.note).toBe("check this");
    expect(after.splits).toEqual([]);
  });

  it("list_transactions with no filter lists this month's, not every transaction ever", async () => {
    const k = await keyFor("edit");
    const today = t.app.now().toISOString().slice(0, 10);
    await t.api("POST", "/api/transactions", { date: today, merchant: "ThisMonth", amountCents: 100 });
    await t.api("POST", "/api/transactions", { date: "2020-01-15", merchant: "LongAgo", amountCents: 100 });
    const r = await tool(k, "list_transactions", {});
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("ThisMonth");
    expect(r.text).not.toContain("LongAgo");
    // a filter still reaches older ones
    expect((await tool(k, "list_transactions", { q: "longago" })).text).toContain("LongAgo");
  });
});
