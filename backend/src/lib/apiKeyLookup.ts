import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { apiKeys } from "../db/schema.js";
import { hashApiKey } from "./auth.js";
import type { KeyAccess } from "./keyAccess.js";

// API keys look like "cd_" + 32 base64url characters (lib/auth.ts generateApiKey)
export const API_KEY_SHAPE = /^cd_[A-Za-z0-9_-]{32}$/;

/** The key with this value, or null (no query for a value that can't be a key). Used by the API and the MCP port. */
export async function findApiKey(db: Db, value: string): Promise<{ id: number; name: string; access: KeyAccess } | null> {
  if (!API_KEY_SHAPE.test(value)) return null;
  const [found] = await db
    .select({ id: apiKeys.id, name: apiKeys.name, access: apiKeys.access })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashApiKey(value)));
  return found ? { ...found, access: found.access as KeyAccess } : null;
}
