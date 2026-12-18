# MCP server for AI assistants — design

Date: 2026-12-17. Source: HomeLab Notebook note "MCP server spec (from HomeLab Notebook)", adapted to this app.
Reference implementation to copy: ByteSize (`backend/src/lib/mcpConfig.ts`, `backend/src/mcp/http.ts`,
`backend/src/mcp/tools.ts`, `backend/tests/mcp-*.test.ts`, README "MCP server for AI assistants").

## Intent

Let Claude (web, phone, Desktop, Code) and other MCP clients read and work with the budget directly: look at
months, transactions, funds and reports, add transactions, and make everyday edits (categorize a transaction,
change a planned amount). Only the MCP endpoint is published to the internet, behind a proxy limited to the AI
provider's addresses. The web app and REST API stay inside the network.

## Goals

1. A second HTTP listener just for MCP: stateless Streamable HTTP (`@modelcontextprotocol/sdk`), JSON responses,
   a fresh MCP server and transport per request. Works as a claude.ai custom connector.
2. Only two routes on that port: `POST /mcp` and `GET /health`. `GET`/`DELETE /mcp` answer 405 with `Allow: POST`.
   Everything else answers 404.
3. Auth with the existing API keys, sent as `X-API-Key`, `Authorization: Bearer`, or `?key=` (checked in that order).
   A missing, malformed, unknown or revoked key gets 401 with `WWW-Authenticate: Bearer realm="Zero Smart Budget"`
   before any MCP handling. Refusals go in the app log (category `api`, level `warning`, only the key's first
   characters), as the REST API does today. When API keys are turned off in Settings, MCP calls are refused the same
   way the REST API refuses them.
4. The tools a client sees depend on the key's level; a tool not on the list can't be called by name (the SDK
   refuses unknown tools, and the REST route's `keyAllows` check refuses it again).
5. Every tool forwards to an existing REST route in-process with `app.inject()` and the caller's key as
   `X-API-Key`, so validation, permissions, error messages and app-log lines are the REST API's. A 4xx/5xx comes
   back as an MCP tool error (`isError: true`) with the API's `error` message (plus `details` when present).
6. Server instructions explain amounts are in cents, months are year/month, read before editing, nothing can be
   deleted here.
7. Docker: the image exposes the MCP port; the repo compose maps it with `MCP_HOST_PORT`.
8. Docs: README section (port, key forms, claude.ai custom connector, `claude mcp add`, limiting the proxy to the
   AI provider's IP ranges, prefer header over `?key=`), version bump to 0.4.0, "What's new" entry.

## Non-goals

- OAuth sign-in for MCP (maybe later).
- Any tool that deletes, closes or reopens months, reorders, touches Plaid connections, manual accounts, settings,
  keys, sign-in, users, backups, exports or the app log.
- Tunnel, proxy or hosting automation in the repo.
- Optimistic concurrency (`baseVersion`). Decided: last save wins, as in ByteSize. Each edit is one field on one row,
  and this app has no version columns. (Spec item 7 and its acceptance test are dropped.)

## Anti-goals (must never happen)

- Any path on the MCP port serving the web app or another API route.
- An API key in a log: `?key=` (and `api_key`, `apikey`, `token`) is redacted in the MCP listener's request log.
- A key gaining powers through MCP that the same key wouldn't have on the REST API.

## Key levels

Today (`lib/keyAccess.ts`): `read`, `add`, `read_add`. New level: **`edit`**, label "Read, add and edit".

- `edit` = everything `read_add` allows, plus the edit routes below.
- Existing keys keep their level and behave exactly as before (no migration; `access` is a text column).
- `keyAllows` gains an `EDIT_ROUTES` set (method + route pattern). `OFF_LIMITS` still wins for everything not in
  `ADD_ROUTES`/`EDIT_ROUTES`/`READ_EXCEPTIONS`.
- `keyDenied` gets a message for an edit attempt with a lower key.
- Settings › Security › API keys: a fourth choice "Read, add and edit — also change transactions and the budget
  plan (never delete or change settings)". The intro text ("No key can change your plan, funds or settings") is
  reworded to match.
- `POST /api/keys` and `PATCH /api/keys/:id` accept `edit` via `KEY_ACCESS`.

### Edit routes (new for `edit` keys)

| Route | Tool |
|---|---|
| `PUT /api/transactions/:id` | `update_transaction` |
| `POST /api/transactions/:id/accept-suggestion` | `accept_suggestion` |
| `POST /api/transactions/accept-suggestions` | `accept_all_suggestions` |
| `PATCH /api/items/:id` | `update_budget_item` |
| `POST /api/groups/:id/items` | `add_budget_item` |
| `POST /api/months/:id/income` | `add_income` |
| `PATCH /api/income/:id` | `update_income` |
| `POST /api/funds/:id/entries` | `add_fund_entry` |
| `POST /api/months/:year/:month` | `start_month` |

## Tools by level

Levels for the tool table: `read`, `add`, `edit`. A key sees:

- `read`: read tools.
- `add`: add tools only (it can't read today, and MCP doesn't change that).
- `read_add`: read + add tools.
- `edit`: read + add + edit tools.

### Read tools (all GET)

`list_months` (`/api/months`), `get_month` (`/api/months/:year/:month` — budget, groups, items, income, totals),
`get_month_close` (`/api/months/:id/close`), `list_transactions` (`/api/transactions`, with the route's own
filters/search), `get_transaction` (`/api/transactions/:id`), `list_merchants` (`/api/merchants`),
`suggest_category` (`/api/transactions/suggest`), `list_funds` (`/api/funds`), `list_fund_entries`
(`/api/funds/:id/entries`), `list_accounts` (`/api/accounts`), `list_bank_connections` (`/api/plaid/items`),
`get_report` (`/api/reports`), `get_cashflow` (`/api/reports/cashflow`).
Tool inputs mirror each route's query/params (the builder reads each route's zod schema).

### Add tools

`add_transaction` (`POST /api/transactions`), `start_bank_sync` (`POST /api/plaid/sync`).

### Edit tools

As in the table above. Inputs mirror the routes' zod schemas. Write tools use strict input objects (unexpected
arguments are errors).

`update_transaction` is the one exception to "thin forwarder": `PUT /api/transactions/:id` is a full replace
(splits included), so the tool reads the transaction (`GET`), overlays only the fields the assistant gave
(`merchant`, `amountCents`, `date`, `type`, `note`, `splits`, `plaidAccountId`), and sends the whole thing back. Giving
`splits` replaces all splits. Leaving fields out keeps them as they are (`checkNumber` included; `autoAssign` is never sent).

`update_budget_item` offers `name`, `plannedCents`, `isTransfer`, `sinkingFundId` and `favorite`, not `groupId`:
moving items between groups stays in the app, with reordering (decided; no extra power either way).

## Layout (copy ByteSize)

- `backend/src/lib/mcpConfig.ts` — `mcpListen(env)`: `MCP_ENABLED` (default on; false/no/0/off turn it off),
  `MCP_PORT` (default 4001; must be 1–65535).
- `backend/src/lib/redact.ts` — `redactUrl()`.
- `backend/src/mcp/http.ts` — `buildMcpApp({ app, db, logger })`: its own Fastify instance (`trustProxy` as the
  main app), `/health` → `{ ok: true, version }`, key check, `/mcp` handler, 405s, 404 handler.
  Key check reuses the main app's lookup (hash, API keys on/off switch, app-log lines) rather than duplicating it.
- `backend/src/mcp/tools.ts` — tool table (name → method, path, level, title, description, input),
  `toolsFor(access)`, `TOOL_ROUTES` (for tests), `INSTRUCTIONS`, `buildMcpServer(app, key)`.
- `backend/src/index.ts` — start the MCP listener after the main app when enabled.
- `backend/package.json` — add `@modelcontextprotocol/sdk` (same major as ByteSize, ^1.32).
- Root `Dockerfile` — `EXPOSE 4000 4001`, `ENV MCP_PORT=4001`.
- `docker-compose.yml` — api service: `MCP_PORT: "4001"` and `"${MCP_HOST_PORT:-4001}:4001"`.
  `.env.example` — `MCP_HOST_PORT`, `MCP_ENABLED`.

### Wrong-key limit (builder's call, flagged)

The REST API has no per-address wrong-key limit for API keys. The MCP port is meant for the internet, so it gets
one: after N wrong keys from one address in a window, answer 429 and log one warning instead of a line per try
(ByteSize behaviour). In-memory, MCP port only.

## Tests (TDD, vitest, `backend/tests/`)

- `mcp-config.test.ts`: defaults, off values, bad port.
- `keyAccess` tests: `edit` allows exactly the edit routes; `read_add` still can't; off-limits stay off.
- `mcp-http.test.ts`: `/health`; 404 for `/`, `/index.html`, `/api/...` (GET and POST, with a valid key);
  405 + `Allow: POST`; 401 + `WWW-Authenticate` for none/malformed/unknown/revoked keys with an app-log line;
  keys off → refused; Bearer, X-API-Key and `?key=` each work for `initialize`, `tools/list`, `tools/call`;
  `?key=` value never appears in the request log; wrong-key limit → 429.
- `mcp-tools.test.ts`: every tool's route is allowed for its level by `keyAllows`; each key level lists exactly
  its tools; a `read` key calling `update_budget_item` by name is refused and nothing changes; an API error comes
  back as a tool error with the API's message; `update_transaction` changes only the given fields and keeps splits
  when `splits` is left out.

## Acceptance

- [ ] A read-only key calling a write tool by name is refused and nothing is written
- [ ] `?key=` never appears in the request log
- [ ] `/`, any API path and `/index.html` on the MCP port return 404; `/health` returns ok
- [ ] A revoked key gets a 401 and an app-log line
- [ ] Bearer, X-API-Key and `?key=` each work for `initialize`, `tools/list` and `tools/call`
- [ ] `MCP_ENABLED=false` means no listener and compose still starts
- [ ] Existing `read`, `add`, `read_add` keys behave exactly as before on the REST API

## Deployment (owner's side, not in the repo)

Map `MCP_HOST_PORT` in the server's compose, point a public hostname (Cloudflare Tunnel / proxy host) at it with
IP restrictions to Anthropic's outbound ranges, create an `edit` key, add the custom connector in Claude.

## Builder notes (checked against the code)

- "Revoked" means deleted (`DELETE /api/keys/:id` removes the row), so a revoked key is an unknown key.
- With API keys off, the REST API answers 403 "API keys are turned off in Settings"; MCP answers the same way.
- The key lookup is inline in `app.ts`'s `onRequest` hook; pull it into a shared helper both listeners use.
- Keys are `cd_` + 32 base64url characters: use that shape for the "malformed key" check.
- There's no `lib/version.ts`; add one (read from `backend/package.json`) for `/health` and the server's version.
- Route zod schemas are inline in handlers; export them or copy them into the tool table (builder's call).

## Left to the builder

Exact tool descriptions and input wording; wrong-key limit numbers (ByteSize's values are fine); README wording
(follow ByteSize's section).
