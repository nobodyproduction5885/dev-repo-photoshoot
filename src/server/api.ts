import express, { type Request, type Response, type NextFunction } from "express";
import { timingSafeEqual } from "node:crypto";
import { createApiApp as coreApi, type ApiOptions as CoreOptions } from "./api-core.js";
import type { Services } from "./services.js";
import { capabilities, invokeOperation } from "./platform-operations.js";
import { hasAuthorityWork, withAuthorityWork } from "./authority-activity.js";

export interface ApiOptions extends CoreOptions {
  authority?: { instanceId: string; startedAt: string };
  requestShutdown?: () => void;
}
function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export function authorityBusy(services: Services) {
  return hasAuthorityWork(services) ||
    services.capture.isBusy() || services.runs.isBusy() || services.assets.isBusy() ||
    services.checkpoints.isBusy() || services.webCheckpoints.isBusy() ||
    Boolean(services.recording?.hasActiveSessions?.()) ||
    Boolean(services.checkpoints?.hasActiveSessions?.()) ||
    Boolean(services.webCheckpoints?.hasActiveSessions?.()) ||
    Boolean(services.capture.windows?.hasActiveReviews?.());
}
/** Both the legacy REST clients and named clients share identity and drain rules. */
export function createApiApp(services: Services, options: ApiOptions = {}) {
  const app = express(); app.disable("x-powered-by");
  app.use("/api", (req, res, next) => {
    if (options.isStopping?.()) { res.status(503).json({ code: "AUTHORITY_STOPPING", error: "The authority is draining its owned work." }); return; }
    const instance = req.header("x-photoshoot-instance");
    if (instance && instance !== options.authority?.instanceId) {
      res.status(409).json({ code: "AUTHORITY_CHANGED", error: "Authority instance changed; re-review transient state." }); return;
    }
    next();
  });
  const platform = express.Router();
  platform.use((req, res, next) => {
    try {
      const host = req.header("host") ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) throw new Error("host");
      const origin = req.header("origin");
      if (req.header("sec-fetch-site")?.toLowerCase() === "cross-site") throw new Error("site");
      if (origin) {
        const parsed = new URL(origin);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("origin");
      }
    } catch { res.status(403).json({ error: "Local same-site requests only.", code: "LOCAL_REQUEST_REQUIRED" }); return; }
    const token = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? req.header("x-photoshoot-token") ?? "";
    if (options.apiToken && !sameSecret(token, options.apiToken)) { res.status(401).json({ error: "API token required.", code: "AUTH_REQUIRED" }); return; }
    res.set("Cache-Control", "no-store"); next();
  });
  platform.use(express.json({ limit: "24mb" }));
  platform.get("/capabilities", (_req, res) => res.json({ ...capabilities(), instanceId: options.authority?.instanceId ?? null }));
  platform.get("/platform/identity", (_req, res) => res.json({ schemaVersion: 1, ...options.authority, kind: "repo-photoshoot.authority" }));
  platform.post("/platform/invoke/:operation", (req, res, next) => {
    // Recheck after body parsing: shutdown may have started while the body arrived.
    if (options.isStopping?.()) { res.status(503).json({ code: "AUTHORITY_STOPPING", error: "The authority is draining its owned work." }); return; }
    void withAuthorityWork(services, () => invokeOperation(services, String(req.params.operation), req.body)).then(value => res.json(value)).catch(next);
  });
  platform.post("/platform/stop", (req, res) => {
    if (!options.authority || req.body?.instanceId !== options.authority.instanceId || req.body?.confirmed !== true || !options.requestShutdown) {
      res.status(409).json({ error: "Explicit current authority confirmation required.", code: "AUTHORITY_REVIEW_REQUIRED" }); return;
    }
    if (authorityBusy(services)) { res.status(409).json({ code: "AUTHORITY_BUSY", error: "Owned work or a reviewed recording/native/checkpoint session is active; release it explicitly before shutdown." }); return; }
    res.json({ stopping: true, instanceId: options.authority.instanceId });
    options.requestShutdown();
  });
  platform.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = error as { statusCode?: number; status?: number; type?: string; code?: string; message?: string };
    const proposed = e.statusCode ?? e.status;
    const status = Number.isInteger(proposed) && proposed! >= 400 && proposed! <= 599 ? proposed! : 400;
    res.status(status).json({ code: e.code ?? (e.type === "entity.too.large" ? "REQUEST_TOO_LARGE" : "INVALID_OPERATION"), error: e.message ?? "Operation failed." });
  });
  app.use("/api", (req, res, next) => {
    if (req.path === "/capabilities" || req.path.startsWith("/platform/")) platform(req, res, next);
    else next();
  });
  app.use(coreApi(services, options)); return app;
}
