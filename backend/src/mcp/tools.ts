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
  pathArgs?: Record<string, string>; // a :param filled from a differently named argument (:id <- groupId)
  level: Level;
  title: string;
  description: string;
  input: z.ZodRawShape;
}

// ---------- inputs, in the words the assistant sees ----------

const id = z.number().int().positive();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("A day, YYYY-MM-DD");
const ym = z.string().regex(/^\d{4}-\d{2}$/).describe("A month, YYYY-MM");
const year = z.number().int().min(2000).max(2100);
const monthNo = z.number().int().min(1).max(12).describe("1-12");
const cents = z.number().int().min(0).describe("In cents: $12.50 is 1250");
const positiveCents = z.number().int().min(1).describe("In cents, more than 0: $12.50 is 1250");
const itemName = z.string().min(1).max(200);
const split = z
  .object({ lineItemId: id.optional().describe("A budget item's id (from get_month)"), incomeItemId: id.optional().describe("An income line's id, for income"), amountCents: positiveCents })
  .describe("One part of a transaction: either lineItemId or incomeItemId, and its amount");
const splits = z.array(split).max(50).describe("Where the money goes: one split = one budget item, several = a split transaction (they add up to the amount), none = unassigned");
const txFields = {
  date: day,
  merchant: z.string().min(1).max(200).describe("Who it was paid to (or from)"),
  amountCents: positiveCents,
  type: z.enum(["expense", "income"]).optional().describe("expense (default) or income"),
  note: z.string().max(2000).nullable().optional(),
  checkNumber: z.string().max(30).nullable().optional(),
  plaidAccountId: z.string().max(100).nullable().optional().describe("The bank account it belongs to (from list_accounts), or null"),
};

const TOOLS: Record<string, Tool> = {
  // ---- read ----
  list_months: { method: "GET", path: "/api/months", level: "read", title: "List months", description: "The budget months that exist, with their ids.", input: {} },
  get_month: { method: "GET", path: "/api/months/:year/:month", level: "read", title: "Read a month's budget", description: "One month's budget: income lines, groups and budget items (with ids, planned and spent amounts) and totals.", input: { year, month: monthNo } },
  get_month_close: { method: "GET", path: "/api/months/:id/close", pathArgs: { id: "monthId" }, level: "read", title: "Month Wrap-Up", description: "What wrapping up a month would do (leftover money, rollovers), or how it was wrapped up.", input: { monthId: id } },
  list_transactions: { method: "GET", path: "/api/transactions", level: "read", title: "List transactions", description: "Transactions, newest first. Filter by a date range (from/to) or a month (year + month), unassigned ones, one budget item, or search words (merchant, note, item, account, or an amount like 12.50). Without a date range, month, budget item or search words it lists this month's.", input: { from: day.optional(), to: day.optional(), year: year.optional(), month: monthNo.optional(), unassigned: z.boolean().optional(), lineItemId: id.optional(), q: z.string().max(100).optional().describe("Search words"), deleted: z.boolean().optional().describe("true lists only deleted transactions") } },
  get_transaction: { method: "GET", path: "/api/transactions/:id", level: "read", title: "Read a transaction", description: "One transaction with its splits.", input: { id } },
  list_merchants: { method: "GET", path: "/api/merchants", level: "read", title: "Merchants", description: "Merchants used before, matching some text.", input: { q: z.string().max(100).optional(), limit: z.number().int().min(1).max(50).optional() } },
  suggest_category: { method: "GET", path: "/api/transactions/suggest", level: "read", title: "Suggest a budget item", description: "Which budget item a merchant's transaction would go on, from past ones.", input: { merchant: z.string().max(200), date: day, type: z.enum(["expense", "income"]).optional(), amountCents: positiveCents.optional() } },
  list_funds: { method: "GET", path: "/api/funds", level: "read", title: "Funds and goals", description: "Sinking funds and goals with their balances (as of a month, if given).", input: { year: year.optional(), month: monthNo.optional(), includeArchived: z.boolean().optional() } },
  list_fund_entries: { method: "GET", path: "/api/funds/:id/entries", pathArgs: { id: "fundId" }, level: "read", title: "A fund's history", description: "Money put into and taken out of one fund or goal.", input: { fundId: id } },
  list_accounts: { method: "GET", path: "/api/accounts", level: "read", title: "Accounts", description: "Bank and manual accounts with balances.", input: {} },
  list_bank_connections: { method: "GET", path: "/api/plaid/items", level: "read", title: "Bank connections", description: "Connected banks and when they last synced (no secrets).", input: {} },
  get_report: { method: "GET", path: "/api/reports", level: "read", title: "Spending report", description: "Spending by group and item over a range of months, with unusual spending.", input: { from: ym, to: ym } },
  get_cashflow: { method: "GET", path: "/api/reports/cashflow", level: "read", title: "Cash flow", description: "Money in and out for one month.", input: { month: ym } },

  // ---- add ----
  add_transaction: { method: "POST", path: "/api/transactions", level: "add", title: "Add a transaction", description: "Add a transaction. Give splits to put it on budget items, or autoAssign to put it where this merchant went last time.", input: { ...txFields, splits: splits.optional(), autoAssign: z.boolean().optional() } },
  start_bank_sync: { method: "POST", path: "/api/plaid/sync", level: "add", title: "Sync banks", description: "Import new transactions from connected banks now.", input: {} },

  // ---- edit ----
  update_transaction: { method: "PUT", path: "/api/transactions/:id", level: "edit", title: "Change a transaction", description: "Change a transaction (read it first with get_transaction). Only the fields given change; giving splits replaces all its splits.", input: { id, ...Object.fromEntries(Object.entries(txFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])), splits: splits.optional() } },
  accept_suggestion: { method: "POST", path: "/api/transactions/:id/accept-suggestion", level: "edit", title: "Accept a suggestion", description: "Put a transaction on the budget item the AI suggested for it.", input: { id } },
  accept_all_suggestions: { method: "POST", path: "/api/transactions/accept-suggestions", level: "edit", title: "Accept suggestions", description: "Accept the AI's suggested budget items for these transactions.", input: { ids: z.array(id).min(1).max(1000) } },
  update_budget_item: { method: "PATCH", path: "/api/items/:id", level: "edit", title: "Change a budget item", description: "Change a budget item (ids from get_month). Only the fields given change. A transfer item is left out of over-budget emails and reports.", input: { id, name: itemName.optional(), plannedCents: cents.optional(), isTransfer: z.boolean().optional(), sinkingFundId: id.nullable().optional().describe("Tie it to a fund or goal (from list_funds), or null"), favorite: z.boolean().optional() } },
  add_budget_item: { method: "POST", path: "/api/groups/:id/items", pathArgs: { id: "groupId" }, level: "edit", title: "Add a budget item", description: "Add a budget item to a group (group ids from get_month).", input: { groupId: id, name: itemName, plannedCents: cents.optional(), sinkingFundId: id.nullable().optional() } },
  add_income: { method: "POST", path: "/api/months/:id/income", pathArgs: { id: "monthId" }, level: "edit", title: "Add an income line", description: "Add a planned income line to a month (month id from get_month or list_months).", input: { monthId: id, name: itemName, plannedCents: cents.optional() } },
  update_income: { method: "PATCH", path: "/api/income/:id", level: "edit", title: "Change an income line", description: "Change an income line's name or planned amount. Only the fields given change.", input: { id, name: itemName.optional(), plannedCents: cents.optional() } },
  add_fund_entry: { method: "POST", path: "/api/funds/:id/entries", pathArgs: { id: "fundId" }, level: "edit", title: "Add to or take from a fund", description: "Put money into a fund or goal (positive cents) or take it out (negative cents).", input: { fundId: id, date: day, amountCents: z.number().int().refine((n) => n !== 0, "Not 0").describe("Cents; negative takes money out"), description: z.string().max(200).optional() } },
  start_month: { method: "POST", path: "/api/months/:year/:month", level: "edit", title: "Start a month", description: "Make a new budget month: blank, from the starter template, or a copy of the month before it.", input: { year, month: monthNo, mode: z.enum(["blank", "template", "copy"]).optional().describe("blank (default), template, or copy") } },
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

const INSTRUCTIONS = `Zero Smart Budget: a zero-based budget. Every dollar of a month's income is planned onto budget items, in groups.
Amounts are whole cents ($12.50 is 1250). Months are a year and a month number; each month has an id (list_months, get_month).
Read before you change: get_month for group, item and income ids; get_transaction before update_transaction.
A transaction's splits say which budget items it goes on: giving splits to update_transaction replaces all of them; leaving them out keeps them.
Nothing can be deleted through this server, and months can't be wrapped up, reopened or reordered here: ask the person to do that in the app.
Which tools you see depends on the API key's access.`;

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

  // The API replaces a transaction whole (splits too), so read it and change only the fields given
  async function updateTransaction(path: string, changes: Record<string, unknown>) {
    const cur = await app.inject({ method: "GET", url: path, headers: { "x-api-key": key.value } });
    if (cur.statusCode >= 400) return call("GET", path);
    const t = cur.json() as Record<string, unknown> & { splits: { lineItemId: number | null; incomeItemId: number | null; amountCents: number }[] };
    const body: Record<string, unknown> = {
      date: t.date,
      merchant: t.merchant,
      amountCents: t.amountCents,
      type: t.type,
      note: t.note,
      checkNumber: t.checkNumber,
      plaidAccountId: t.plaidAccountId,
      // A split whose budget item or income line was deleted belongs nowhere now: leave it out
      splits: t.splits.filter((sp) => sp.lineItemId || sp.incomeItemId).map((sp) => (sp.lineItemId ? { lineItemId: sp.lineItemId, amountCents: sp.amountCents } : { incomeItemId: sp.incomeItemId, amountCents: sp.amountCents })),
    };
    for (const [k, v] of Object.entries(changes)) if (v !== undefined) body[k] = v;
    return call("PUT", path, body);
  }

  for (const name of toolsFor(key.access)) {
    const tool = TOOLS[name];
    const input = tool.method === "GET" ? tool.input : z.strictObject(tool.input);
    server.registerTool(name, { title: tool.title, description: tool.description, inputSchema: input, annotations: { readOnlyHint: tool.method === "GET" } }, async (args: Record<string, unknown>) => {
      const rest: Record<string, unknown> = { ...args };
      // :params from the arguments, then the rest as the query (GET) or the body
      const path = tool.path.replace(/:(\w+)/g, (_m, p: string) => {
        const arg = tool.pathArgs?.[p] ?? p;
        const v = rest[arg];
        delete rest[arg];
        return encodeURIComponent(String(v));
      });
      if (name === "update_transaction") return updateTransaction(path, rest);
      // Every transaction ever can be megabytes: with nothing to narrow it down, list this month's
      if (name === "list_transactions" && ["from", "to", "year", "month", "lineItemId", "q"].every((k) => rest[k] === undefined || rest[k] === "")) {
        const now = app.now();
        rest.year = now.getFullYear();
        rest.month = now.getMonth() + 1;
      }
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
