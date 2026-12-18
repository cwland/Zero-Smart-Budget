import { readFileSync } from "node:fs";

// The app's version, from backend/package.json (two folders up from both src/lib and dist/lib)
export const APP_VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
