// What an API key may do. Picked when the key is created (and changeable later):
//  - read:     look at budgets, transactions, funds, goals and accounts
//  - add:      add transactions (and start a bank sync, which also only adds transactions)
//  - read_add: both
//  - edit:     both, plus everyday edits: change a transaction, accept AI suggestions, change or add a
//              budget item or income line, add to a fund, start a month (EDIT_ROUTES)
// No key can delete anything, close or reorder months, or change settings, other keys or sign-in details.
export const KEY_ACCESS = ["read", "add", "read_add", "edit"] as const;
export type KeyAccess = (typeof KEY_ACCESS)[number];

export const KEY_ACCESS_LABELS: Record<KeyAccess, string> = {
  read: "Read only",
  add: "Add transactions",
  read_add: "Read + add transactions",
  edit: "Read, add and edit",
};

// Never open to a key, even to read: secrets, backups, sign-in and key management
const OFF_LIMITS = ["/api/settings", "/api/keys", "/api/auth", "/api/export", "/api/backups", "/api/plaid", "/api/dev", "/api/profile", "/api/import", "/api/logs", "/api/updates"];

// The only writes a key can make
const ADD_ROUTES = new Set(["POST /api/transactions", "POST /api/plaid/sync"]);

// The edits an "edit" key can make (never a delete)
export const EDIT_ROUTES = new Set([
  "PUT /api/transactions/:id",
  "POST /api/transactions/:id/accept-suggestion",
  "POST /api/transactions/accept-suggestions",
  "PATCH /api/items/:id",
  "POST /api/groups/:id/items",
  "POST /api/months/:id/income",
  "PATCH /api/income/:id",
  "POST /api/funds/:id/entries",
  "POST /api/months/:year/:month",
]);

const canRead = (a: KeyAccess) => a === "read" || a === "read_add" || a === "edit";
const canAdd = (a: KeyAccess) => a === "add" || a === "read_add" || a === "edit";

// route is the matched route pattern, e.g. "GET /api/transactions/:id"
// Readable even though their area is off limits (bank names and sync status, no secrets)
const READ_EXCEPTIONS = new Set(["/api/plaid/items"]);

export function keyAllows(access: KeyAccess, method: string, path: string): boolean {
  if (method === "GET" && READ_EXCEPTIONS.has(path)) return canRead(access);
  if (ADD_ROUTES.has(`${method} ${path}`)) return canAdd(access);
  if (EDIT_ROUTES.has(`${method} ${path}`)) return access === "edit";
  if (OFF_LIMITS.some((p) => path === p || path.startsWith(p + "/"))) return false;
  if (method === "GET" || method === "HEAD") return canRead(access);
  return false;
}

export function keyDenied(access: KeyAccess, method: string): string {
  const label = KEY_ACCESS_LABELS[access];
  if (method === "GET" && access === "add") return `This API key can only add transactions (${label})`;
  return `This API key's access (${label}) doesn't allow this`;
}
