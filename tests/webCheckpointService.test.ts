import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebCheckpointService, externalPageRunner } from "../src/server/web-checkpoint-service.js";
import { webCheckpointSchemas, type PageCheckpointPlan, type WebCheckpointFrame } from "../src/shared/web-checkpoints.js";
import type { ProjectStore } from "../src/server/project-store.js";
import type { CaptureEngine } from "../src/server/capture-engine.js";
import type { LoadedProject } from "../src/shared/types.js";

const opened: WebCheckpointService[] = [];
const roots: string[] = [];
afterEach(async () => { opened.splice(0).forEach(service => service.close()); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
function fixture() {
  let time = Date.now();
  const project: LoadedProject = { root: "/qa/web", manifest: { version: 1, id: "web-qa", name: "Web QA", repositoryRoot: ".", target: { kind: "web", url: "http://127.0.0.1:3210" } },
    scenes: [{ version: 1, id: "invoice", name: "Invoice", path: "/", steps: [] }], packs: [],
    shots: [{ version: 1, id: "saved", name: "Saved", sceneId: "invoice", viewport: { width: 320, height: 240 }, frame: { kind: "viewport" }, composition: { width: 400, height: 300, background: "#ffffff", padding: 10, radius: 0, shadow: false }, validation: { requiredSelectors: ["#saved"], stableForMs: 0 }, output: { filename: "saved.png", approvedDirectory: "docs/assets" } }] };
  const execute = vi.fn().mockResolvedValue({ id: "run-saved", status: "passed", comparison: { baselineExists: true }, artifacts: {} });
  const service = new WebCheckpointService({ get: vi.fn(async () => structuredClone(project)) } as unknown as ProjectStore, { runExternalFrame: execute } as unknown as CaptureEngine, () => time);
  opened.push(service);
  return { project, service, execute, advance: (ms: number) => { time += ms; } };
}
async function start(f: ReturnType<typeof fixture>) {
  await f.service.start({ sessionId: "invoice-test", projectId: "web-qa", privacyAcknowledged: true });
  return f.service.prepare({ sessionId: "invoice-test", checkpoint: "after-save", shotId: "saved" });
}
async function frame(plan: PageCheckpointPlan): Promise<WebCheckpointFrame> {
  const bytes = await sharp({ create: { width: plan.viewport.width, height: plan.viewport.height, channels: 4, background: "white" } }).png().toBuffer();
  return { sessionId: plan.sessionId, preparationId: plan.preparationId, recipeFingerprint: plan.recipeFingerprint, sourceOrigin: plan.sourceOrigin, pngBase64: bytes.toString("base64"), viewport: { width: plan.viewport.width, height: plan.viewport.height }, context: { deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "light", reducedMotion: false }, checks: plan.checks.map(check => ({ id: check.id, passed: true })) };
}
describe("test-owned page checkpoints", () => {
  it("delegates once to the common engine, returns explicit source identity, and rejects replay", async () => {
    const f = fixture(), plan = await start(f), input = await frame(plan);
    const result = await f.service.captureFrame(input);
    expect(result).toMatchObject({ targetMode: "test-owned-page", evidenceSource: "authorized-test-owned-page", checkpoint: "after-save", sequence: 1, outcome: "same" });
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.execute.mock.calls[0][0]).toBe("web-qa");
    expect(f.execute.mock.calls[0][1]).toBe("saved");
    await expect(f.service.captureFrame(input)).rejects.toThrow(/consumed/);
  });
  it("never treats a missing baseline as a reproduced asset", async () => {
    const f = fixture(); f.execute.mockResolvedValue({ status: "passed", comparison: { baselineExists: false } });
    const plan = await start(f);
    expect(await f.service.captureFrame(await frame(plan))).toMatchObject({ outcome: "unbaselined" });
  });
  it("refuses changed recipes before the capture engine or target is touched", async () => {
    const f = fixture(), plan = await start(f), input = await frame(plan);
    f.project.shots[0].composition.padding = 20;
    await expect(f.service.captureFrame(input)).rejects.toThrow(/recipes changed/);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it("refuses expired preparations and closed sessions", async () => {
    const f = fixture(), plan = await start(f), input = await frame(plan);
    f.advance(60001);
    await expect(f.service.captureFrame(input)).rejects.toThrow(/expired/);
    f.service.stop({ sessionId: plan.sessionId });
    await expect(f.service.prepare({ sessionId: plan.sessionId, checkpoint: "later", shotId: plan.shotId })).rejects.toThrow(/expired/);
  });
  it("refuses concurrent creation of the same caller-owned session ID", async () => {
    const f = fixture();
    const result = await Promise.allSettled([f.service.start({ sessionId: "one", projectId: "web-qa", privacyAcknowledged: true }), f.service.start({ sessionId: "one", projectId: "web-qa", privacyAcknowledged: true })]);
    expect(result.filter(item => item.status === "fulfilled")).toHaveLength(1);
  });
  it("does not silently resolve an external test port or enable a remote target", async () => {
    const f = fixture(); f.project.manifest.target = { kind: "web", url: "http://127.0.0.1:${PHOTOSHOOT_PORT}" };
    await expect(f.service.start({ sessionId: "one", projectId: "web-qa", privacyAcknowledged: true })).rejects.toThrow(/concrete/);
    f.project.manifest.target = { kind: "web", url: "https://example.com" };
    await expect(f.service.start({ sessionId: "two", projectId: "web-qa", privacyAcknowledged: true })).rejects.toThrow(/Remote target/);
  });
  it("bounds caller-page selector and rule budgets without disguising a recipe-change refusal", async () => {
    const masks = fixture();
    masks.project.scenes[0].hideSelectors = Array.from({ length: 256 }, (_, i) => `[data-sensitive="${i}"]`);
    await masks.service.start({ sessionId: "bounded-masks", projectId: "web-qa", privacyAcknowledged: true });
    await expect(masks.service.prepare({ sessionId: "bounded-masks", checkpoint: "test", shotId: "saved" })).rejects.toThrow(/mask selector budget/);
    const rules = fixture();
    rules.project.shots[0].validation.requiredText = ["secret".repeat(900)];
    await rules.service.start({ sessionId: "bounded-rules", projectId: "web-qa", privacyAcknowledged: true });
    await expect(rules.service.prepare({ sessionId: "bounded-rules", checkpoint: "test", shotId: "saved" })).rejects.toThrow(/validation rule is too long/);
  });
  it("rejects origin, dimension, fact-set and PNG mismatches before writing any image", async () => {
    const f = fixture(), plan = await start(f), good = await frame(plan);
    await expect(externalPageRunner(plan, { ...good, sourceOrigin: "http://127.0.0.1:9999" })).rejects.toThrow(/origin/);
    await expect(externalPageRunner(plan, { ...good, viewport: { width: 640, height: 480 } })).rejects.toThrow(/viewport/);
    await expect(externalPageRunner(plan, { ...good, checks: [] })).rejects.toThrow(/facts/);
    await expect(externalPageRunner(plan, { ...good, pngBase64: Buffer.from("not an image").toString("base64") })).rejects.toThrow(/PNG/);
    expect(webCheckpointSchemas["checkpoints.web.capture"].safeParse({ ...good, outputPath: "C:/outside.png" }).success).toBe(false);
  });
  it("writes only to the engine-provided raw path, preserves failed client facts and leaves page ownership outside", async () => {
    const f = fixture(), plan = await start(f), input = await frame(plan);
    input.checks[0].passed = false;
    const runner = await externalPageRunner(plan, input), root = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-external-png-")); roots.push(root);
    const raw = path.join(root, "raw.png");
    const result = await runner.capture({ project: f.project, shot: f.project.shots[0], scene: f.project.scenes[0], rawPath: raw });
    expect(result.validation.passed).toBe(false);
    expect((await sharp(await fs.readFile(raw)).metadata()).width).toBe(320);
    expect(result.source).toBe(plan.sourceOrigin);
    await runner.stop();
  });
});
