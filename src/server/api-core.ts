import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { chromium } from "playwright";
import type { RunReport } from "../shared/types.js";
import { baselineArtifactUrl, RUN_ARTIFACT_KINDS, runArtifactUrl, type RunArtifactKind } from "../shared/urls.js";
import { createProjectConfiguration } from "./project-create.js";
import type { Services } from "./services.js";
import { pathExists } from "./json.js";
import { resolveInsideReal } from "./contained-path.js";
import { APP_VERSION } from "../shared/version.js";
import { errorCode, HttpError } from "./errors.js";
import { withAuthorityWork } from "./authority-activity.js";

export interface ApiOptions {
  staticDirectory?: string;
  apiToken?: string;
  version?: string;
  isStopping?: () => boolean;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

function localRequestAllowed(request: Request): boolean {
  try {
    const host = request.header("host") ?? "";
    const parsedHost = new URL(`http://${host}`);
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(host) || !LOOPBACK_HOSTS.has(normalizeHostname(parsedHost.hostname))) return false;
    if (request.header("sec-fetch-site")?.toLowerCase() === "cross-site") return false;
    const origin = request.header("origin");
    if (!origin) return true;
    const parsedOrigin = new URL(origin);
    return ["http:", "https:"].includes(parsedOrigin.protocol)
      && parsedOrigin.origin === origin
      && LOOPBACK_HOSTS.has(normalizeHostname(parsedOrigin.hostname));
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorStatus(error: unknown): number {
  if (error && typeof error === "object" && "statusCode" in error) {
    const status = Number((error as { statusCode?: unknown }).statusCode);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  return 500;
}

function serializeReport(report: RunReport) {
  return {
    ...report,
    artifactUrls: {
      raw: runArtifactUrl(report.id, "raw"),
      framed: runArtifactUrl(report.id, "framed"),
      final: runArtifactUrl(report.id, "final"),
      diff: report.artifacts.diff ? runArtifactUrl(report.id, "diff") : undefined,
      report: runArtifactUrl(report.id, "report")
    }
  };
}

type AsyncHandler = (request: Request, response: Response, next: NextFunction) => Promise<unknown>;

function routeParameter(value: string | string[]): string {
  if (Array.isArray(value)) throw new Error("Expected one route parameter value.");
  return value;
}

export function createApiApp(services: Services, options: ApiOptions = {}) {
  const app = express();
  // Account for the operation promise even if its HTTP client disconnects.
  const asyncRoute = (handler: AsyncHandler) => (request: Request, response: Response, next: NextFunction): void => {
    if (options.isStopping?.()) {
      response.status(503).json({ code: "AUTHORITY_STOPPING", error: "The authority is draining its owned work." });
      return;
    }
    void withAuthorityWork(services, () => handler(request, response, next)).catch(next);
  };
  app.disable("x-powered-by");
  app.use((request, response, next) => {
    if (!localRequestAllowed(request)) {
      response.status(403).json({
        error: "Repo Photoshoot accepts local same-site requests only.",
        code: "LOCAL_REQUEST_REQUIRED"
      });
      return;
    }
    next();
  });
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_request, response) => {
    response.json({
      ok: true,
      version: options.version ?? APP_VERSION,
      pid: process.pid,
      time: new Date().toISOString()
    });
  });

  app.use("/api", (request, response, next) => {
    if (!options.apiToken) {
      next();
      return;
    }
    const bearer = request.header("authorization")?.replace(/^Bearer\s+/i, "");
    const explicit = request.header("x-photoshoot-token");
    if (bearer !== options.apiToken && explicit !== options.apiToken) {
      response.status(401).json({ error: "A valid local API token is required.", code: "AUTH_REQUIRED" });
      return;
    }
    next();
  });

  app.use("/api/test-sessions", (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });

  app.post("/api/test-sessions", asyncRoute(async (request, response) => {
    response.status(201).json(await services.checkpoints.start(request.body));
  }));

  app.post("/api/test-sessions/:sessionId/checkpoints", asyncRoute(async (request, response) => {
    const result = await services.checkpoints.captureCheckpoint(
      routeParameter(request.params.sessionId),
      request.body
    );
    response.status(201).json({
      ...result,
      report: serializeReport(result.report)
    });
  }));

  app.delete("/api/test-sessions/:sessionId", asyncRoute(async (request, response) => {
    response.json(services.checkpoints.stop(routeParameter(request.params.sessionId)));
  }));

  app.get("/api/artifacts/runs/:runId/:kind", asyncRoute(async (request, response) => {
    const kindValue = routeParameter(request.params.kind);
    if (!RUN_ARTIFACT_KINDS.includes(kindValue as RunArtifactKind)) {
      response.status(404).json({ error: "Unknown run artifact.", code: "ARTIFACT_NOT_FOUND" });
      return;
    }
    const filename = await services.runs.artifactPath(
      routeParameter(request.params.runId),
      kindValue as RunArtifactKind
    );
    if (!filename || !(await pathExists(filename))) {
      response.status(404).json({ error: "Artifact not found.", code: "ARTIFACT_NOT_FOUND" });
      return;
    }
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    response.sendFile(filename, { dotfiles: "allow" });
  }));

  app.use("/api/native", (_request, response, next) => {
    response.set("Cache-Control", "no-store"); next();
  });
  app.get("/api/native/support", asyncRoute(async (_request, response) => {
    response.json(await services.capture.windows.support());
  }));
  app.post("/api/native/:projectId/discover", asyncRoute(async (request, response) => {
    response.json(await services.capture.windows.discover(routeParameter(request.params.projectId)));
  }));
  app.post("/api/native/:projectId/review", asyncRoute(async (request, response) => {
    response.json(await services.capture.windows.review(routeParameter(request.params.projectId), request.body));
  }));
  app.post("/api/native/:projectId/inspect", asyncRoute(async (request, response) => {
    if (request.body && Object.keys(request.body).length) {
      response.status(400).json({ error: "Native UIA inspection does not accept input fields.", code: "BAD_REQUEST" });
      return;
    }
    response.json(await services.capture.windows.inspect(routeParameter(request.params.projectId)));
  }));
  app.post("/api/native/:projectId/action-preview", asyncRoute(async (request, response) => {
    response.json(await services.capture.windows.previewAction(routeParameter(request.params.projectId), request.body));
  }));
  app.post("/api/native/:projectId/action-execute", asyncRoute(async (request, response) => {
    response.json(await services.capture.windows.executeAction(routeParameter(request.params.projectId), request.body));
  }));
  app.delete("/api/native/:projectId/review", asyncRoute(async (request, response) => {
    await services.capture.windows.release(routeParameter(request.params.projectId));
    response.json({ released: true });
  }));

  app.get("/api/artifacts/projects/:projectId/shots/:shotId/baseline", asyncRoute(async (request, response) => {
    const project = await services.projects.get(routeParameter(request.params.projectId));
    const shotId = routeParameter(request.params.shotId);
    const shot = project.shots.find((candidate) => candidate.id === shotId);
    if (!shot) {
      response.status(404).json({ error: "Shot not found.", code: "SHOT_NOT_FOUND" });
      return;
    }
    const filename = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename));
    if (!(await pathExists(filename))) {
      response.status(404).json({ error: "Approved baseline not found.", code: "ARTIFACT_NOT_FOUND" });
      return;
    }
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    response.sendFile(filename, { dotfiles: "allow" });
  }));

  app.use("/artifacts", (_request, response) => {
    response.status(410).json({
      error: "Path-based artifact access is retired. Use a run or baseline artifact URL.",
      code: "SCOPED_ARTIFACT_REQUIRED"
    });
  });

  app.get("/api/snapshot", asyncRoute(async (request, response) => {
    const summaries = await services.projects.summaries();
    const requested = typeof request.query.projectId === "string" ? request.query.projectId : undefined;
    const projects = await services.projects.list();
    const selected = projects.find((project) => project.manifest.id === requested) ?? projects[0];
    response.json({
      projects: summaries,
      selected,
      recentRuns: await services.runs.summaries(50),
      settings: {
        workspaceFile: services.workspace.paths.workspaceFile,
        runsDirectory: services.runs.paths.runsDirectory,
        apiTokenEnabled: Boolean(options.apiToken),
        version: options.version ?? APP_VERSION
      }
    });
  }));

  app.post("/api/onboarding/inspect", asyncRoute(async (request, response) => {
    const root = String(request.body?.root ?? "").trim();
    if (!root) {
      response.status(400).json({ error: "root is required" });
      return;
    }
    response.json(await services.onboarding.inspect(root));
  }));
  app.post("/api/onboarding/preview", asyncRoute(async (request, response) => {
    response.json(await services.onboarding.preview(request.body?.draft));
  }));
  app.post("/api/onboarding/test", asyncRoute(async (request, response) => {
    response.json(await services.onboarding.testLaunch(request.body));
  }));
  app.post("/api/onboarding/apply", asyncRoute(async (request, response) => {
    response.status(201).json(await services.onboarding.apply(request.body));
  }));

  app.use("/api/recordings", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  app.post("/api/projects/:projectId/recording-plan", asyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.json(await services.recording.plan(routeParameter(request.params.projectId), request.body.sceneId, request.body.viewport));
  }));
  app.post("/api/recordings", asyncRoute(async (request, response) => {
    response.json(await services.recording.start(request.body));
  }));
  app.get("/api/recordings/:id", asyncRoute(async (request, response) => {
    response.json(await services.recording.get(routeParameter(request.params.id)));
  }));
  app.delete("/api/recordings/:id", asyncRoute(async (request, response) => {
    await services.recording.stop(routeParameter(request.params.id));
    response.json({ stopped: true });
  }));
  app.post("/api/recordings/:id/preview", asyncRoute(async (request, response) => {
    response.json(await services.recording.refresh(routeParameter(request.params.id)));
  }));
  app.post("/api/recordings/:id/inspect", asyncRoute(async (request, response) => {
    response.json(await services.recording.inspect(routeParameter(request.params.id), request.body));
  }));
  app.post("/api/recordings/:id/interact", asyncRoute(async (request, response) => {
    response.json(await services.recording.interact(routeParameter(request.params.id), request.body));
  }));
  app.post("/api/recordings/:id/edit", asyncRoute(async (request, response) => {
    response.json(await services.recording.edit(routeParameter(request.params.id), request.body.sequenceRevision, request.body.edit));
  }));
  app.post("/api/recordings/:id/replay", asyncRoute(async (request, response) => {
    response.json(await services.recording.replay(routeParameter(request.params.id), request.body.sequenceRevision, request.body.through));
  }));
  app.post("/api/recordings/:id/checkpoint", asyncRoute(async (request, response) => {
    response.json(await services.recording.checkpoint(routeParameter(request.params.id), request.body.sequenceRevision, request.body.checkpoint));
  }));
  app.post("/api/recordings/:id/save-preview", asyncRoute(async (request, response) => {
    response.json(await services.recording.previewSave(routeParameter(request.params.id), request.body.sequenceRevision, request.body.pack));
  }));
  app.post("/api/recordings/:id/save", asyncRoute(async (request, response) => {
    response.json(await services.recording.save(routeParameter(request.params.id), request.body));
  }));

  app.get("/api/projects", asyncRoute(async (_request, response) => {
    response.json(await services.projects.summaries());
  }));
  app.get("/api/projects/:projectId", asyncRoute(async (request, response) => {
    response.json(await services.projects.get(routeParameter(request.params.projectId)));
  }));
  app.post("/api/projects/register", asyncRoute(async (request, response) => {
    const root = String(request.body?.root ?? "");
    if (!root) {
      response.status(400).json({ error: "root is required" });
      return;
    }
    await services.workspace.register(root);
    response.status(201).json(await services.projects.loadByRoot(root));
  }));
  app.post("/api/projects/create", (_request, response) => {
    response.status(410).json({ error: "Legacy project creation is retired. Use guided onboarding or the explicit init surface.", code: "GUIDED_ONBOARDING_REQUIRED" });
  });
  app.post("/api/projects/init", asyncRoute(async (request, response) => {
    const root = String(request.body?.root ?? "").trim();
    const name = String(request.body?.name ?? "").trim();
    const url = String(request.body?.url ?? "").trim();
    if (!root || !name || !url) {
      response.status(400).json({ error: "root, name, and url are required" });
      return;
    }
    const manifest = await createProjectConfiguration({ root, name,
      id: request.body?.id ? String(request.body.id) : undefined,
      description: request.body?.description ? String(request.body.description) : undefined,
      url,
      startCommand: request.body?.startCommand ? String(request.body.startCommand) : undefined,
      workingDirectory: request.body?.workingDirectory ? String(request.body.workingDirectory) : undefined,
      readyPath: request.body?.readyPath ? String(request.body.readyPath) : undefined,
      initialPath: request.body?.initialPath ? String(request.body.initialPath) : undefined,
      environment: request.body?.environment && typeof request.body.environment === "object" ? request.body.environment as Record<string, string> : undefined
    });
    await services.workspace.register(path.resolve(root));
    response.status(201).json(manifest);
  }));
  app.delete("/api/projects/:projectId", asyncRoute(async (request, response) => {
    const project = await services.projects.get(routeParameter(request.params.projectId));
    await services.workspace.unregister(project.root);
    response.status(204).end();
  }));
  app.put("/api/projects/:projectId/shots/:shotId", asyncRoute(async (request, response) => {
    if (routeParameter(request.params.shotId) !== request.body?.id) { response.status(400).json({ error: "Path shot ID and body shot ID must match." }); return; }
    response.json(await services.projects.saveShot(routeParameter(request.params.projectId), request.body));
  }));
  app.post("/api/projects/:projectId/shots", asyncRoute(async (request, response) => {
    response.status(201).json(await services.projects.saveShot(routeParameter(request.params.projectId), request.body));
  }));
  app.delete("/api/projects/:projectId/shots/:shotId", asyncRoute(async (request, response) => {
    await services.projects.removeShot(routeParameter(request.params.projectId), routeParameter(request.params.shotId));
    response.status(204).end();
  }));
  app.put("/api/projects/:projectId/scenes/:sceneId", asyncRoute(async (request, response) => {
    if (routeParameter(request.params.sceneId) !== request.body?.id) { response.status(400).json({ error: "Path scene ID and body scene ID must match." }); return; }
    response.json(await services.projects.saveScene(routeParameter(request.params.projectId), request.body));
  }));
  app.put("/api/projects/:projectId/packs/:packId", asyncRoute(async (request, response) => {
    if (routeParameter(request.params.packId) !== request.body?.id) { response.status(400).json({ error: "Path pack ID and body pack ID must match." }); return; }
    response.json(await services.projects.savePack(routeParameter(request.params.projectId), request.body));
  }));
  app.post("/api/projects/:projectId/shots/:shotId/run", asyncRoute(async (request, response) => {
    const report = await services.capture.runShot(routeParameter(request.params.projectId), routeParameter(request.params.shotId));
    response.status(201).json(serializeReport(report));
  }));
  app.post("/api/projects/:projectId/packs/:packId/run", asyncRoute(async (request, response) => {
    const reports = await services.capture.runPack(routeParameter(request.params.projectId), routeParameter(request.params.packId));
    response.status(201).json(reports.map(serializeReport));
  }));
  app.get("/api/runs", asyncRoute(async (request, response) => {
    const limit = Math.max(1, Math.min(500, Number(request.query.limit ?? 100)));
    response.json((await services.runs.listReports(limit)).map(serializeReport));
  }));
  app.get("/api/runs/:runId", asyncRoute(async (request, response) => {
    response.json(serializeReport(await services.runs.get(routeParameter(request.params.runId))));
  }));
  app.post("/api/runs/:runId/approve", asyncRoute(async (request, response) => {
    if (!request.body || Object.keys(request.body).length !== 1 || request.body.approvalConfirmed !== true) {
      response.status(409).json({ error: "Explicit confirmation of this baseline approval is required.", code: "APPROVAL_CONFIRMATION_REQUIRED" });
      return;
    }
    const report = await services.runs.get(routeParameter(request.params.runId));
    if (report.status === "failed") { response.status(409).json({ error: "Failed captures cannot be approved." }); return; }
    const project = await services.projects.get(report.projectId);
    const destination = await services.runs.approve(project, report);
    response.json({ approved: true, destination, baselineUrl: baselineArtifactUrl(project.manifest.id, report.shotId) });
  }));
  app.get("/api/projects/:projectId/shots/:shotId/baseline", asyncRoute(async (request, response) => {
    const project = await services.projects.get(routeParameter(request.params.projectId));
    const shotId = routeParameter(request.params.shotId);
    const shot = project.shots.find((candidate) => candidate.id === shotId);
    if (!shot) { response.status(404).json({ error: "Shot not found." }); return; }
    const filename = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename));
    const exists = await pathExists(filename);
    response.json({ exists, path: filename, url: exists ? baselineArtifactUrl(project.manifest.id, shotId) : undefined });
  }));
  app.get("/api/doctor", asyncRoute(async (_request, response) => {
    const executable = chromium.executablePath();
    response.json({ node: process.version, platform: process.platform, architecture: process.arch, chromiumExecutable: executable, chromiumInstalled: await pathExists(executable),
      workspaceFile: services.workspace.paths.workspaceFile, runsDirectory: services.runs.paths.runsDirectory, projectCount: (await services.projects.list()).length });
  }));

  if (options.staticDirectory) {
    const staticDirectory = path.resolve(options.staticDirectory);
    app.use(express.static(staticDirectory));
    app.use(async (request, response, next) => {
      if (request.path.startsWith("/api") || request.path.startsWith("/artifacts")) { next(); return; }
      const index = path.join(staticDirectory, "index.html");
      if (await pathExists(index)) response.sendFile(index);
      else next();
    });
  }
  app.use((request, response) => { response.status(404).json({ error: `Not found: ${request.method} ${request.path}` }); });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (_request.path.startsWith("/api/recordings") && !(error instanceof HttpError)) {
      response.status(400).json({ error: "Recording operation failed. Refresh the preview and check the reviewed input.", code: "INVALID_RECORDING_INPUT" }); return;
    }
    response.status(errorStatus(error)).json({ error: errorMessage(error), code: errorCode(error),
      details: error && typeof error === "object" && "details" in error ? (error as { details?: unknown }).details : undefined,
      stack: process.env.NODE_ENV === "development" && error instanceof Error ? error.stack : undefined });
  });
  return app;
}
