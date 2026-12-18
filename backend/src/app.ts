import path from "node:path";
import userRoutes from "./routes/users.js";
import { asRole, roleAllows, roleDenied, type Role } from "./lib/roles.js";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { eq } from "drizzle-orm";
import type { Db } from "./db/index.js";
import { apiKeys, users } from "./db/schema.js";
import { logEvent } from "./lib/appLog.js";
import { findApiKey } from "./lib/apiKeyLookup.js";
import { trustProxy } from "./lib/trustProxy.js";
import { redactUrl } from "./lib/redact.js";
import logRoutes from "./routes/logs.js";
import featureRoutes from "./routes/features.js";
import updateRoutes from "./routes/updates.js";
import { UpdateService, type UpdateFetch } from "./lib/updates.js";
import { isOn } from "./lib/features.js";
import passkeyRoutes from "./routes/passkeys.js";
import oauthRoutes from "./routes/oauth.js";
import { backupKeyFromEnv, type BackupSecrets } from "./lib/settingsBackup.js";
import { keyAllows, keyDenied } from "./lib/keyAccess.js";
import { HttpError } from "./lib/errors.js";
import { verifyToken } from "./lib/auth.js";
import authRoutes from "./routes/auth.js";
import keyRoutes from "./routes/keys.js";
import budgetRoutes from "./routes/budget.js";
import transactionRoutes from "./routes/transactions.js";
import reportRoutes from "./routes/reports.js";
import fundRoutes from "./routes/funds.js";
import exportRoutes from "./routes/export.js";
import profileRoutes from "./routes/profile.js";
import settingsRoutes from "./routes/settings.js";
import plaidRoutes from "./routes/plaid.js";
import accountRoutes from "./routes/accounts.js";
import devResetRoutes from "./routes/devReset.js"; // TEMPORARY testing tool
import { MailService, type EmailConfig, type TransportFactory } from "./lib/mail.js";
import { PlaidService, type PlaidFetch } from "./lib/plaid.js";
import { AiService, type AiFetch } from "./lib/ai.js";
import { markActive, notifyNewSignIn } from "./lib/notifications.js";
import { setNewDeviceHandler } from "./lib/sessions.js";
import { sessionForToken } from "./lib/sessions.js";

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    jwtSecret: string;
    backupDir: string;
    backupKey: { key: string | null; problem: string | null };
    backupSecrets: () => BackupSecrets;
    oauthFetch?: typeof fetch;
    backupKeep: number;
    mail: MailService;
    plaid: PlaidService;
    ai: AiService;
    updates: UpdateService;
    now: () => Date; // the clock (tests set the date)
  }
  interface FastifyRequest {
    auth?: { method: "token"; userId: number; sessionId: number; role: Role } | { method: "apiKey"; keyId: number };
  }
}

export interface AppOptions {
  db: Db;
  jwtSecret: string;
  logger?: boolean | Record<string, unknown>; // true, or pino options (tests pass a stream)
  backupDir?: string;
  backupKey?: string; // BACKUP_KEY: encrypts saved keys and passwords inside backups
  oauthFetch?: typeof fetch; // tests: a fake OAuth provider
  backupKeep?: number;
  emailEnv?: EmailConfig | null; // email settings from .env (used when none are saved in the app)
  mailTransport?: TransportFactory; // tests swap in a fake
  plaidFetch?: PlaidFetch; // tests swap in a fake Plaid
  aiFetch?: AiFetch; // tests swap in a fake AI
  updateFetch?: UpdateFetch; // tests swap in a fake GitHub
  updateRepo?: string; // where releases are published (UPDATE_REPO)
  githubToken?: string | null; // GITHUB_TOKEN: needed while that repository is private
  now?: () => Date; // tests set "today"
}

// Backups go in <repo>/backups unless BACKUP_DIR says otherwise
export const defaultBackupDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../backups");

// Routes anyone can call without logging in
const PUBLIC_ROUTES = new Set([
  "GET /api/health",
  "GET /api/auth/status",
  "POST /api/auth/setup",
  "POST /api/auth/login",
  "POST /api/auth/forgot",
  "POST /api/auth/reset",
  "GET /api/auth/invite",
  "POST /api/auth/invite/accept",
  "POST /api/auth/passkey/login/options",
  "POST /api/auth/passkey/login/verify",
  "POST /api/auth/oauth/start",
  "GET /api/auth/oauth/callback",
  "POST /api/auth/oauth/finish",
]);

export function buildApp({ db, jwtSecret, logger = false, backupDir = defaultBackupDir, backupKeep = 30, backupKey = process.env.BACKUP_KEY, oauthFetch, emailEnv = null, mailTransport, plaidFetch, aiFetch, updateFetch, updateRepo = process.env.UPDATE_REPO || "cwland/Zero-Smart-Budget", githubToken = process.env.GITHUB_TOKEN || null, now = () => new Date() }: AppOptions): FastifyInstance {
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error("JWT_SECRET must be set to at least 16 characters");
  }

  // Behind a proxy on this machine or Docker's network (Vite in development, Nginx Proxy Manager in
  // Docker), take the visitor's address from X-Forwarded-For so devices show their real IP (lib/trustProxy.ts)
  // Logged addresses never show one-time tokens or keys (invite links carry ?token=)
  const log = logger
    ? { ...(typeof logger === "object" ? logger : {}), serializers: { req: (r: { method: string; url: string; ip?: string }) => ({ method: r.method, url: redactUrl(r.url), remoteAddress: r.ip }) } }
    : false;
  const app = Fastify({ logger: log, trustProxy: trustProxy() });
  app.decorate("db", db);
  app.decorate("jwtSecret", jwtSecret);
  app.decorate("backupDir", backupDir);
  app.decorate("oauthFetch", oauthFetch);
  const bk = backupKeyFromEnv(backupKey);
  app.decorate("backupKey", bk);
  app.decorate("backupSecrets", () => ({ jwtSecret, backupKey: bk.key }));
  app.decorate("backupKeep", backupKeep);
  app.decorate("mail", new MailService(db, jwtSecret, emailEnv, mailTransport));
  setNewDeviceHandler((s) => notifyNewSignIn(db, app.mail, s)); // the new sign-in email
  app.decorate("plaid", new PlaidService(db, jwtSecret, plaidFetch));
  app.decorate("ai", new AiService(db, jwtSecret, aiFetch));
  app.decorate("now", now);
  app.decorate("updates", new UpdateService(db, updateRepo, githubToken, updateFetch, now));

  // Every response: never shown inside another site's frame, no content-type guessing, and no
  // referrer (sign-in, reset and invite links carry one-time tokens)
  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Content-Security-Policy", "frame-ancestors 'none'");
    reply.header("Referrer-Policy", "no-referrer");
  });

  // Every /api route needs a login token or an API key, except the public ones
  app.addHook("onRequest", async (req) => {
    // Go by the route Fastify will actually run, never the raw address: the router decodes it first,
    // so /%61pi/export runs /api/export (a raw-address check let that through without a login)
    const routeUrl = req.routeOptions.url;
    if (!routeUrl || !routeUrl.startsWith("/api/") || PUBLIC_ROUTES.has(`${req.method} ${routeUrl}`)) return;

    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      const claims = verifyToken(header.slice(7), jwtSecret);
      if (claims) {
        // Tokens issued before the last "sign out everywhere" / password change no longer work
        const [user] = await db.select({ tv: users.tokenVersion, role: users.role }).from(users).where(eq(users.id, claims.userId));
        // ...and its device hasn't been signed out
        const session = user && user.tv === claims.tokenVersion ? await sessionForToken(db, req, header.slice(7), claims, app.now()) : null;
        if (session) {
          const role = asRole(user.role);
          const path = routeUrl;
          if (!roleAllows(role, req.method, path)) throw new HttpError(403, roleDenied(role));
          req.auth = { method: "token", userId: claims.userId, sessionId: session.id, role };
          await markActive(db, claims.userId, app.now().getTime()); // for the "come back" nudge
          return;
        }
      }
    }

    const key = req.headers["x-api-key"];
    if (typeof key === "string" && key) {
      const found = await findApiKey(db, key);
      if (found) {
        // Settings > API keys switched off: every key is refused (the keys are kept)
        if (!(await isOn(db, "apiKeys"))) {
          await logEvent(db, { category: "api", level: "warning", source: `API key "${found.name}"`, event: `Refused ${req.method} ${req.url.split("?")[0]}: API keys are turned off`, detail: "Turn them back on in Settings › API keys" });
          throw new HttpError(403, "API keys are turned off in Settings");
        }
        const access = found.access;
        const path = routeUrl;
        if (!keyAllows(access, req.method, path)) {
          await logEvent(db, { category: "api", level: "warning", source: `API key "${found.name}"`, event: `Refused ${req.method} ${path}: not allowed for this key`, detail: keyDenied(access, req.method) });
          throw new HttpError(403, keyDenied(access, req.method));
        }
        req.auth = { method: "apiKey", keyId: found.id };
        await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, found.id));
        return;
      }
      await logEvent(db, { category: "api", level: "warning", source: req.ip, event: `Refused ${req.method} ${req.url.split("?")[0]}: unknown API key`, detail: `The key started with ${key.slice(0, 6)}…` });
    }

    throw new HttpError(401, "Not logged in");
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: "Invalid request",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.status(status).send({ error: (err as Error).message });
    }
    req.log.error(err);
    void logEvent(db, { category: "api", level: "error", source: `${req.method} ${req.routeOptions.url ?? req.url.split("?")[0]}`, event: "Server error", detail: (err as Error).message });
    return reply.status(500).send({ error: "Something went wrong" });
  });

  app.get("/api/health", async () => ({ status: "ok", app: "Zero Smart Budget" }));

  app.register(authRoutes);
  app.register(keyRoutes);
  app.register(logRoutes);
  app.register(featureRoutes);
  app.register(updateRoutes);
  app.register(passkeyRoutes);
  app.register(oauthRoutes);
  app.register(budgetRoutes);
  app.register(transactionRoutes);
  app.register(fundRoutes);
  app.register(reportRoutes);
  app.register(exportRoutes);
  app.register(profileRoutes);
  app.register(userRoutes);
  app.register(settingsRoutes);
  app.register(plaidRoutes);
  app.register(accountRoutes);
  // TEMPORARY testing tool: never in the production image (NODE_ENV=production)
  if (process.env.NODE_ENV !== "production") app.register(devResetRoutes);

  return app;
}
