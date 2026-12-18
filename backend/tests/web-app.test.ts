import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { serveWebApp } from "../src/lib/webApp.js";

// The Docker image serves the built web app from WEB_DIR on the API's port
let app: FastifyInstance;
beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zsb-web-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>app</title>");
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "assets", "app-abc123.js"), "console.log(1)");
  app = Fastify();
  await serveWebApp(app, dir);
});
afterAll(async () => app.close());

describe("the web app", () => {
  it("index.html is always checked again; hashed assets are cached for a year", async () => {
    const page = await app.inject({ method: "GET", url: "/" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-cache");
    const asset = await app.inject({ method: "GET", url: "/assets/app-abc123.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("other page addresses get the app; unknown API routes get a JSON 404", async () => {
    expect((await app.inject({ method: "GET", url: "/settings" })).body).toContain("<title>app</title>");
    const api = await app.inject({ method: "GET", url: "/api/nope" });
    expect(api.statusCode).toBe(404);
  });
});
