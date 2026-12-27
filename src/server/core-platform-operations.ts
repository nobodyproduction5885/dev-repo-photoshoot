import { z } from "zod";
import type { Services } from "./services.js";
import { APP_VERSION } from "../shared/version.js";
import { isOperation, operationCatalogue, operationSchemas } from "../shared/operations.js";
import { mcpRunArtifact, mcpRunView } from "./mcp-artifacts.js";
import { createProjectConfiguration } from "./project-create.js";
import type { ApplyOnboardingRequest, TestLaunchRequest } from "../shared/onboarding.js";
import type { RecordingStart, InteractionRequest, SequenceEdit, PackOptions } from "../shared/recording.js";
import { HttpError } from "./errors.js";

export function capabilities() {
  return { schemaVersion: 1, applicationVersion: APP_VERSION, manifestVersions: [1],
    platform: process.platform, architecture: process.arch, authority: "one-service-per-runtime-home",
    validation: "implementation-pending-final-qualification",
    runners: { web: true, windows: process.platform === "win32" && process.arch === "x64" },
    nativeActionScope: "reviewed-direct-child-win32-push-button-command",
    interfaces: ["studio", "http", "cli", "mcp"], operations: operationCatalogue() };
}
/** Named operations delegate to existing owners; never arbitrary URLs or methods. */
export async function invokeOperation(s: Services, name: string, input: unknown): Promise<unknown> {
  if (!isOperation(name)) throw new HttpError("Unknown Photoshoot operation.", 404, "OPERATION_NOT_FOUND");
  const a = operationSchemas[name].parse(input ?? {}) as Record<string, unknown>;
  const p = String(a.projectId ?? ""), sid = String(a.sessionId ?? "");
  const n = (a.input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "capabilities": return capabilities();
    case "projects.list": return s.projects.summaries();
    case "projects.get": return s.projects.get(p);
    case "projects.register": {
      const candidate = await s.projects.loadByRoot(String(a.root));
      if ((await s.projects.list()).some(item => item.manifest.id === candidate.manifest.id && item.root !== candidate.root)) throw new HttpError("Another root owns this project ID.", 409, "PROJECT_ID_CONFLICT");
      await s.workspace.register(candidate.root); return candidate;
    }
    case "projects.init": {
      const draft = z.object({ root: z.string(), name: z.string(), id: z.string().optional(), url: z.string(), startCommand: z.string().optional(), workingDirectory: z.string().optional(), readyPath: z.string().optional(), initialPath: z.string().optional() }).strict().parse(a);
      const manifest = await createProjectConfiguration(draft); await s.workspace.register(draft.root); return manifest;
    }
    case "onboarding.inspect": return s.onboarding.inspect(String(a.root));
    case "onboarding.preview": return s.onboarding.preview(a.draft);
    case "onboarding.test": return s.onboarding.testLaunch(a as unknown as TestLaunchRequest);
    case "onboarding.apply": return s.onboarding.apply(a as unknown as ApplyOnboardingRequest);
    case "run.shot": return s.capture.runShot(p, String(a.shotId));
    case "run.pack": return s.capture.runPack(p, String(a.packId));
    case "runs.recent": return s.runs.summaries(Number(a.limit));
    case "runs.get": return mcpRunView(s.runs, String(a.runId));
    case "runs.artifact": { const artifact = await mcpRunArtifact(s.runs, String(a.runId), String(a.kind)); return { metadata: artifact.metadata, data: artifact.data.toString("base64") }; }
    case "runs.approve": {
      const report = await s.runs.get(String(a.runId));
      if (report.status === "failed") throw new HttpError("Failed captures cannot be approved.", 409, "FAILED_RUN");
      return { approved: true, destination: await s.runs.approve(await s.projects.get(report.projectId), report) };
    }
    case "native.support": return s.capture.windows.support();
    case "native.discover": return s.capture.windows.discover(p);
    case "native.review": return s.capture.windows.review(p, n);
    case "native.inspect": return s.capture.windows.inspect(p);
    case "native.action.preview": return s.capture.windows.previewAction(p, n);
    case "native.action.execute": return s.capture.windows.executeAction(p, n);
    case "native.release": await s.capture.windows.release(p); return { released: true };
    case "recording.plan": return s.recording.plan(p, String(a.sceneId ?? ""), a.viewport as Parameters<Services["recording"]["plan"]>[2]);
    case "recording.start": return s.recording.start(a as unknown as RecordingStart);
    case "recording.get": return s.recording.get(sid);
    case "recording.stop": await s.recording.stop(sid); return { stopped: true };
    case "recording.preview": return s.recording.refresh(sid);
    case "recording.inspect": return s.recording.inspect(sid, n as Parameters<Services["recording"]["inspect"]>[1]);
    case "recording.interact": return s.recording.interact(sid, n as unknown as InteractionRequest);
    case "recording.edit": return s.recording.edit(sid, Number(n.sequenceRevision), n.edit as SequenceEdit);
    case "recording.replay": return s.recording.replay(sid, Number(n.sequenceRevision), n.through as number);
    case "recording.checkpoint": return s.recording.checkpoint(sid, Number(n.sequenceRevision), n.checkpoint as Parameters<Services["recording"]["checkpoint"]>[2]);
    case "recording.save.preview": return s.recording.previewSave(sid, Number(n.sequenceRevision), n.pack as PackOptions);
    case "recording.save": return s.recording.save(sid, n as Parameters<Services["recording"]["save"]>[1]);
    case "checkpoints.start": return s.checkpoints.start(a);
    case "checkpoints.capture": return s.checkpoints.captureCheckpoint(sid, n);
    case "checkpoints.stop": return s.checkpoints.stop(sid);
  }
}
