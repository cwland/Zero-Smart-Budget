# MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second, internet-safe port that serves MCP tools over the budget, using API keys, with a new "Read, add and edit" key level.

**Architecture:** Copy ByteSize's layout (`lib/mcpConfig.ts`, `mcp/http.ts`, `mcp/tools.ts`). The MCP listener is its own Fastify instance with only `/mcp` and `/health`; each tool calls an existing REST route in-process with `app.inject()` and the caller's key as `X-API-Key`, so the main app's `onRequest` hook (key on/off switch, `keyAllows`, app-log lines) decides everything.

**Tech Stack:** Fastify 5, TypeScript (ESM), drizzle + Postgres, zod 4, vitest, `@modelcontextprotocol/sdk` ^1.32 (stateless Streamable HTTP, JSON responses).

**Spec:** `docs/superpowers/specs/2026-12-17-mcp-server-design.md`

## Global Constraints

- MCP container port 4001 (`DEFAULT_MCP_PORT = 4001`); `MCP_ENABLED` default on, `false|no|0|off` (trimmed, case-insensitive) turn it off; `MCP_PORT` must be an integer 1–65535.
- Key level values: `read`, `add`, `read_add`, `edit`. Label for `edit`: "Read, add and edit". Default for new keys stays `read_add`.
- No tool deletes, closes/reopens months, reorders, or touches Plaid connections, manual accounts, settings, keys, sign-in, users, backups, exports or the app log.
- API key shape: `cd_` + 32 base64url characters (`/^cd_[A-Za-z0-9_-]{32}$/`).
- `WWW-Authenticate: Bearer realm="Zero Smart Budget"` on every 401 from the MCP port.
- Never log a key: `?key=`, `api_key=`, `apikey=`, `token=` values become `[hidden]` in the MCP request log; app-log lines show only `key.slice(0, 6)…`.
- Version 0.4.0 in `backend/package.json` and `frontend/package.json`.
- Tests: `cd backend && npx vitest run <file>`; needs local Postgres with the `corysdollar_test` database.

## Review Focus

1. A `read_add` key (the default, used by n8n today) must behave exactly as before on every REST route — Task 1 test "existing levels unchanged".
2. `update_transaction` with only `{ id, note }` must keep splits, amount, date and check number — Task 4 test.
3. A valid key while API keys are switched off in Settings must be refused on `/mcp` (403, app-log line), not silently served — Task 3 test.
4. `?key=` in the address must work but never reach any log line, including Fastify's request log on error paths — Task 3 test.
5. An `add` key must see only `add_transaction` and `start_bank_sync` (it can't read on REST either) — Task 4 test.

---

### Task 1: "Read, add and edit" key level

**Files:**
- Modify: `backend/src/lib/keyAccess.ts`, `backend/src/db/schema.ts` (comment only), `frontend/src/components/SecuritySettings.tsx`
- Test: `backend/tests/key-access.test.ts`

**Interfaces:**
- Produces: `KEY_ACCESS = ["read", "add", "read_add", "edit"]`, `EDIT_ROUTES: Set<string>` (exported, entries `"METHOD /route/pattern"`), `keyAllows(access, method, path)`, `keyDenied(access, method)` — signatures unchanged.

- [ ] **Step 1: Write the failing tests** in `key-access.test.ts`:
  - `"edit: can read, add and make the allowed edits"`: an `edit` key gets 200 on `GET /api/months`, 201 on `POST /api/transactions`, 200 on `PATCH /api/items/:id` `{ plannedCents: 5000 }`, 200 on `PUT /api/transactions/:id`.
  - `"edit: still can't delete or touch settings"`: `DELETE /api/items/:id`, `DELETE /api/transactions/:id`, `POST /api/months/:id/close`, `PUT /api/groups/:id/items/order`, `GET /api/settings/features`, `GET /api/keys` → 403.
  - `"existing levels unchanged"`: `read_add` key gets 403 on `PATCH /api/items/:id` and `PUT /api/transactions/:id`, 201 on `POST /api/transactions`.
  - `"every EDIT_ROUTES entry is allowed for edit only"`: for each entry, `keyAllows("edit", m, p)` true and `keyAllows("read_add", m, p)` false.
  - Extend the existing "is chosen when the key is made" test: `makeKey("edit")` returns `access: "edit"`; `PATCH /api/keys/:id { access: "edit" }` → 200.
- [ ] **Step 2: Run** `npx vitest run tests/key-access.test.ts` — Expected: new tests FAIL (400 on `access: "edit"`).
- [ ] **Step 3: Implement** in `keyAccess.ts`: add `"edit"` to `KEY_ACCESS`, label `"Read, add and edit"`; `EDIT_ROUTES` = exactly `PUT /api/transactions/:id`, `POST /api/transactions/:id/accept-suggestion`, `POST /api/transactions/accept-suggestions`, `PATCH /api/items/:id`, `POST /api/groups/:id/items`, `POST /api/months/:id/income`, `PATCH /api/income/:id`, `POST /api/funds/:id/entries`, `POST /api/months/:year/:month`. `canRead`/`canAdd` include `edit`; in `keyAllows`, check `EDIT_ROUTES` (true only for `edit`) right after `ADD_ROUTES`. Update the header comment.
- [ ] **Step 4: Frontend:** `SecuritySettings.tsx` — `KeyAccess` type gains `"edit"`; add an `ACCESS` choice `{ value: "edit", label: "Read, add and edit", text: "Also change transactions and the budget plan. Never deletes or changes settings." }`; reword the intro's "No key can change your plan, funds or settings" to "No key can delete anything or change your settings." Run `cd frontend && npx tsc --noEmit` — Expected: no errors.
- [ ] **Step 5: Run** `npx vitest run tests/key-access.test.ts` — Expected: PASS. Then `npm test` — Expected: all PASS.
- [ ] **Step 6: Commit** `git add -- backend/src/lib/keyAccess.ts backend/src/db/schema.ts backend/tests/key-access.test.ts frontend/src/components/SecuritySettings.tsx && git commit -m "Add the Read, add and edit API key level"`

### Task 2: Shared key lookup, version, MCP config, redaction, wrong-key limiter

**Files:**
- Create: `backend/src/lib/apiKeyLookup.ts`, `backend/src/lib/version.ts`, `backend/src/lib/mcpConfig.ts`, `backend/src/lib/redact.ts`, `backend/src/lib/wrongKeys.ts`
- Modify: `backend/src/app.ts` (use `findApiKey`)
- Test: `backend/tests/mcp-config.test.ts`

**Interfaces:**
- Produces:
  - `API_KEY_SHAPE: RegExp`; `findApiKey(db: Db, value: string): Promise<{ id: number; name: string; access: KeyAccess } | null>` (returns null without a query when the shape doesn't match).
  - `APP_VERSION: string` (read from `backend/package.json`, resolved relative to the module file so it works from `src/` and `dist/`).
  - `DEFAULT_MCP_PORT = 4001`; `mcpListen(env: Record<string, string | undefined>): { enabled: boolean; port: number }` (copy ByteSize's).
  - `redactUrl(url: string): string` (copy ByteSize's).
  - `class WrongKeyLimiter { constructor(max = 10, windowMs = 15 * 60_000); failed(ip: string, nowMs: number): { over: boolean; justOver: boolean; waitMs: number } }` — counts failures per ip in a fixed window starting at the first failure; `over` once count > max; `justOver` only on the first over call in a window.

- [ ] **Step 1: Write failing tests** in `mcp-config.test.ts`: `mcpListen({})` → `{ enabled: true, port: 4001 }`; each of `"false","No"," 0 ","off"` → `enabled: false`; `MCP_PORT: "5000"` → 5000; `"0"`, `"70000"`, `"abc"` throw `/MCP_PORT/`. `redactUrl("/mcp?key=cd_abc&x=1")` → `"/mcp?key=[hidden]&x=1"`, also `api_key`, `token`. `APP_VERSION` matches `/^\d+\.\d+\.\d+$/`. Limiter: 10 fails not over; 11th `over: true, justOver: true`; 12th `justOver: false`; after `windowMs` passes, not over. `findApiKey(db, "nope")` → null; a created key → its `{ id, name, access }`.
- [ ] **Step 2: Run** `npx vitest run tests/mcp-config.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the five modules; in `app.ts` replace the inline `db.select(...).where(keyHash)` with `findApiKey(db, key)` (behavior otherwise identical).
- [ ] **Step 4: Run** `npx vitest run tests/mcp-config.test.ts` then `npm test` — Expected: all PASS.
- [ ] **Step 5: Commit** the six files and the test by path: `git commit -m "Shared API key lookup, version and MCP config helpers" -- <paths>`

### Task 3: The MCP port

**Files:**
- Create: `backend/src/mcp/http.ts`, `backend/src/mcp/tools.ts` (with one tool, `list_months`, for now)
- Modify: `backend/package.json` (add `@modelcontextprotocol/sdk` ^1.32)
- Test: `backend/tests/mcp-http.test.ts`

**Interfaces:**
- Consumes: `findApiKey`, `isOn(db, "apiKeys")`, `logEvent`, `redactUrl`, `APP_VERSION`, `WrongKeyLimiter` (Task 2).
- Produces:
  - `buildMcpApp(opts: { app: FastifyInstance; db: Db; logger?: boolean | Record<string, unknown>; limiter?: WrongKeyLimiter }): Promise<FastifyInstance>`
  - `interface McpKey { value: string; name: string; access: KeyAccess }`; `buildMcpServer(app: FastifyInstance, key: McpKey): McpServer` (in `tools.ts`).

- [ ] **Step 1: npm install** `cd backend && npm install @modelcontextprotocol/sdk@^1.32` — Expected: added to dependencies.
- [ ] **Step 2: Write failing tests** in `mcp-http.test.ts` (copy ByteSize's harness: `HEADERS`, `INIT`, `rpc`, `post`, log stream capture; key made with `access: "edit"`):
  - `GET /health` → 200 `{ ok: true, version: APP_VERSION }`.
  - `/`, `/index.html`, `/api/months`, `/api/health`, `/api/keys` (GET with a valid key) and `POST /api/transactions` → 404.
  - `GET`/`DELETE /mcp` → 405, `allow: POST`.
  - No key, `x-api-key: nope`, a well-shaped unknown key, and a deleted key → 401 with `www-authenticate` `/Bearer realm="Zero Smart Budget"/`; the unknown and deleted cases add an app-log row whose event matches `/Refused MCP request/` and detail contains only the first 6 characters.
  - API keys switched off (`PUT /api/settings/features { apiKeys: false }` as login) → `/mcp` with a valid key is 403 with error `"API keys are turned off in Settings"` and an app-log row.
  - Bearer, X-API-Key and `?key=` each succeed for `initialize`, `tools/list` (contains `list_months`) and `tools/call list_months`.
  - After a `?key=` call, no captured log line contains the key value; one contains `key=[hidden]`.
  - 11 unknown keys from one ip → the 11th is 429; exactly one app-log warning about too many wrong keys.
- [ ] **Step 3: Run** `npx vitest run tests/mcp-http.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement** `http.ts` following ByteSize's `http.ts` (key from `X-API-Key`, then `Bearer`, then `?key=`; stateless transport per request with `enableJsonResponse: true`; `reply.hijack()`; 405s; 404 handler; logger serializer using `redactUrl`). Keys-off check: `findApiKey` hit but `!(await isOn(db, "apiKeys"))` → 403 + the same app-log line the REST hook writes. `tools.ts`: the tool table type, `toolsFor`, `INSTRUCTIONS` placeholder, `call()` that injects with `{ "x-api-key": key.value }` and maps ≥400 to `{ isError: true, content: [{ type: "text", text: message }] }` (message = body.error plus `details` joined as `path: message; …`).
- [ ] **Step 5: Run** the test file, then `npm test` — Expected: all PASS.
- [ ] **Step 6: Commit** by path: `git commit -m "MCP port: /mcp and /health only, API key auth" -- backend/package.json backend/package-lock.json backend/src/mcp backend/tests/mcp-http.test.ts`

### Task 4: All the tools

**Files:**
- Modify: `backend/src/mcp/tools.ts`
- Test: `backend/tests/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `buildMcpApp`, `McpKey`, `EDIT_ROUTES`, `keyAllows` (Tasks 1, 3).
- Produces: `TOOL_ROUTES: Record<string, { method: "GET" | "POST" | "PUT" | "PATCH"; path: string; level: "read" | "add" | "edit" }>`, `toolsFor(access: KeyAccess): string[]`.

Tool names, routes and levels are the spec's "Tools by level" lists and edit-route table, exactly. `toolsFor`: `read` → read; `add` → add; `read_add` → read + add; `edit` → all. Read tools take each route's params/query; write tools use `z.strictObject`. `annotations.readOnlyHint` = method is GET. `update_budget_item` inputs: `id`, `name`, `plannedCents`, `isTransfer`, `sinkingFundId`, `favorite` (no `groupId`). `update_transaction` inputs: `id` plus optional `merchant`, `amountCents`, `date`, `type`, `note`, `splits`, `plaidAccountId`; handler GETs `/api/transactions/:id`, builds the PUT body from the current transaction's `transactionSchema` fields (including `checkNumber`, never `autoAssign`) overlaid with the given fields, then PUTs. `INSTRUCTIONS`: amounts are in cents (negative not used; `type` says income/expense), months are year + month, read before editing (`get_month` for item ids, `get_transaction` before `update_transaction`), giving `splits` replaces all splits, nothing can be deleted here, start a month with `mode` blank/template/copy.

- [ ] **Step 1: Write failing tests** in `mcp-tools.test.ts`:
  - `"every tool's route is allowed for its level"`: for each `TOOL_ROUTES` entry, `keyAllows(level === "read" ? "read" : level === "add" ? "add" : "edit", method, path)` is true; and every `EDIT_ROUTES` entry is some tool's route.
  - `"each level lists exactly its tools"`: `tools/list` for `read`, `add`, `read_add`, `edit` keys equals `toolsFor(level)`; `add` → `["add_transaction", "start_bank_sync"]`.
  - `"a read key can't call an edit tool by name"`: `tools/call update_budget_item { id, plannedCents: 1 }` with a `read` key → error result; the item's `plannedCents` is unchanged.
  - `"API errors come back as tool errors"`: `update_income` on a missing id → `isError: true`, text matches `/not found/i`.
  - `"update_transaction changes only what's given"`: create a split transaction with a check number via REST; `update_transaction { id, note: "hi" }` → note is "hi", splits, amount, date, checkNumber unchanged.
  - `"update_budget_item has no groupId"`: passing `groupId` → error result (strict input), nothing moved.
  - One happy-path call each for `get_month`, `add_transaction`, `update_budget_item`, `add_fund_entry`, `start_month`.
- [ ] **Step 2: Run** `npx vitest run tests/mcp-tools.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the full table and `update_transaction` handler in `tools.ts`.
- [ ] **Step 4: Run** the file, then `npm test` and `npx tsc --noEmit` — Expected: all PASS, no type errors.
- [ ] **Step 5: Commit** by path: `git commit -m "MCP tools for reading, adding and editing the budget" -- backend/src/mcp/tools.ts backend/tests/mcp-tools.test.ts`

### Task 5: Start it, ship it, document it

**Files:**
- Modify: `backend/src/index.ts`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `README.md`, `frontend/src/changelog.ts`, `backend/package.json`, `frontend/package.json`

**Interfaces:**
- Consumes: `mcpListen`, `buildMcpApp` (Tasks 2, 3).

- [ ] **Step 1: index.ts:** after `app.listen(...)` succeeds, `const mcpCfg = mcpListen(process.env); if (mcpCfg.enabled) { const mcp = await buildMcpApp({ app, db, logger: true }); await mcp.listen({ port: mcpCfg.port, host: "0.0.0.0" }); }` (log and exit on error like the main listener).
- [ ] **Step 2: Docker:** root `Dockerfile` — `ENV ... MCP_PORT=4001`, `EXPOSE 4000 4001`. `docker-compose.yml` api service — `MCP_PORT: "4001"` with a comment, port `"${MCP_HOST_PORT:-4001}:4001"`. `.env.example` — commented `MCP_HOST_PORT=4001` and `MCP_ENABLED=true` with one-line explanations. Verify `MCP_HOST_PORT=4999 docker compose config` shows `4999:4001`, and with `MCP_ENABLED=false` the config still renders.
- [ ] **Step 3: README:** "MCP server for AI assistants" section after the API keys section, following ByteSize's: port 4001 only serves `/mcp` and `/health`; `MCP_HOST_PORT`/`MCP_ENABLED`/`MCP_PORT`; tools follow the key's level, nothing is deleted, make a **Read, add and edit** key for an assistant; the three key forms with the prefer-header warning; Claude custom connector `https://<your MCP host>/mcp?key=cd_…`; `claude mcp add --transport http zero-smart-budget https://<your MCP host>/mcp --header "X-API-Key: cd_…"`; publish on its own hostname, allow only the AI provider's addresses (Anthropic's published outbound IP ranges); wrong-key limit and logging. Update the API key levels description to include the new level.
- [ ] **Step 4: Release:** both `package.json` versions → `0.4.0`; new top `CHANGELOG` entry `{ version: "0.4.0", date: "2026-12-17", changes: [...] }`: one line on the MCP server for Claude and other assistants (its own port, only the AI endpoint), one on the new "Read, add and edit" key level, one for server owners on `MCP_HOST_PORT` and publishing it.
- [ ] **Step 5: Verify:** `npm test` (all PASS), `cd backend && npx tsc --noEmit`, `cd frontend && npx tsc --noEmit`; then `npm run dev`, and `curl -s localhost:4001/health` → `{"ok":true,"version":"0.4.0"}`, `curl -s -o /dev/null -w '%{http_code}' localhost:4001/` → `404`.
- [ ] **Step 6: Commit** by path: `git commit -m "Version 0.4.0: MCP server for AI assistants" -- <the eight files>`
