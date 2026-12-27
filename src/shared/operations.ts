import { z } from "zod";
import { assetSchemas } from "./asset-operations.js";
import { webCheckpointSchemas } from "./web-checkpoints.js";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const object = z.record(z.string(), z.unknown());
const project = z.object({ projectId: id }).strict();
const recording = z.object({ sessionId: id }).strict();
const payload = z.object({ sessionId: id, input: object }).strict();
const reviewedLaunch = z.object({ draft: object, inspectionFingerprint: hash, planFingerprint: hash, trustConfirmed: z.literal(true) }).strict();

/** Shared catalogue consumed by service, CLI, MCP and capability discovery. */
export const operationSchemas = {
  "capabilities": z.object({}).strict(),
  "projects.list": z.object({}).strict(),
  "projects.get": project,
  "projects.register": z.object({ root: z.string().min(1).max(4096) }).strict(),
  "projects.init": object,
  "onboarding.inspect": z.object({ root: z.string().min(1).max(4096) }).strict(),
  "onboarding.preview": z.object({ draft: object }).strict(),
  "onboarding.test": reviewedLaunch,
  "onboarding.apply": reviewedLaunch.extend({ expectedRevision: hash }).strict(),
  "run.shot": project.extend({ shotId: id }).strict(),
  "run.pack": project.extend({ packId: id }).strict(),
  "runs.recent": z.object({ limit: z.number().int().min(1).max(100).default(25) }).strict(),
  "runs.get": z.object({ runId: id }).strict(),
  "runs.artifact": z.object({ runId: id, kind: z.enum(["raw", "framed", "final", "diff", "report"]) }).strict(),
  "runs.approve": z.object({ runId: id, approvalConfirmed: z.literal(true) }).strict(),
  "native.support": z.object({}).strict(),
  "native.discover": project,
  "native.review": project.extend({ input: object }).strict(),
  "native.inspect": project,
  "native.action.preview": project.extend({ input: object }).strict(),
  "native.action.execute": project.extend({ input: object }).strict(),
  "native.release": project,
  "recording.plan": project.extend({ sceneId: id, viewport: object.optional() }).strict(),
  "recording.start": object,
  "recording.get": recording,
  "recording.stop": recording,
  "recording.preview": recording,
  "recording.inspect": payload,
  "recording.interact": payload,
  "recording.edit": payload,
  "recording.replay": payload,
  "recording.checkpoint": payload,
  "recording.save.preview": payload,
  "recording.save": payload,
  "checkpoints.start": z.object({ sessionId: id, projectId: id, targetMode: z.literal("native-reviewed-window") }).strict(),
  "checkpoints.capture": payload,
  "checkpoints.stop": recording,
  ...assetSchemas,
  ...webCheckpointSchemas
} as const;
export type Operation = keyof typeof operationSchemas;
export function isOperation(name: string): name is Operation { return Object.hasOwn(operationSchemas, name); }
export function operationCatalogue() {
  return Object.entries(operationSchemas).map(([name, schema]) => ({
    name, inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
    approval: name === "runs.approve" || name === "assets.promote" ? "explicit" : "never-implicit",
    validation: "pending-roadmap-batch"
  }));
}
