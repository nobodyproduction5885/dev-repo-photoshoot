import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServices, type Services } from "../../src/server/services";
import { RecordingService } from "../../src/server/recording-service";
import type { RecordingSnapshot } from "../../src/shared/recording";

describe.sequential("recorder vertical workflow", () => {
  let root: string;
  let home: string;
  let services: Services;
  let session: RecordingSnapshot;
  let priorHome: string | undefined;
  let priorDisable: string | undefined;
  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-recorder-proof-"));
    root = path.join(home, "repository");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "recorder-fixture", type: "module", scripts: { serve: "node server.mjs" } }));
    await fs.writeFile(path.join(root, "server.mjs"), `
import http from "node:http";
const html = \`<!doctype html><html><head><title>Recorder fixture</title><style>body{font:24px Arial;background:#eef2ff;padding:40px}button,input,select{font:inherit;margin:12px}#result{padding:40px;background:#bfdbfe}</style></head><body>
<h1>Reader</h1><button data-testid="study" aria-label="Open study">Open study</button>
<button>Duplicate</button><button>Duplicate</button>
<label>Search<input name="query"></label><input data-testid="private-entry" type="password" name="password" value="private-password">
<label>Language<select name="language"><option value="en">English</option><option value="es">Spanish</option></select></label>
<div id="result">Psalm 23</div><button data-testid="live">Start ticker</button><span id="tick"></span>
<script>document.querySelector('[data-testid="study"]').onclick=()=>{document.querySelector('#result').textContent='Study result';location.hash='/study';sessionStorage.setItem('visited','yes')};document.querySelector('[data-testid=live]').onclick=()=>{let count=0;const timer=setInterval(()=>document.querySelector('#tick').textContent=String(++count),10);setTimeout(()=>clearInterval(timer),6000)};</script></body></html>\`;
http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end(html)}).listen(Number(process.env.PHOTOSHOOT_PORT),'127.0.0.1');
`);
    priorHome = process.env.PHOTOSHOOT_HOME; priorDisable = process.env.PHOTOSHOOT_DISABLE_DEMO;
    process.env.PHOTOSHOOT_HOME = path.join(home, "long-workspace-".repeat(8), "runtime"); process.env.PHOTOSHOOT_DISABLE_DEMO = "1";
    services = await createServices();
    const inspection = await services.onboarding.inspect(root);
    expect(inspection.candidates.length).toBeGreaterThan(0);
    const draft = { root, name: "Recorder fixture", id: "recorder-fixture", plan: { framework: "static-node" as const, workingDirectory: ".", startCommand: '${PHOTOSHOOT_NODE} server.mjs', url: 'http://127.0.0.1:${PHOTOSHOOT_PORT}', readyPath: "/", initialPath: "/" } };
    const preview = await services.onboarding.preview(draft);
    const trust = { draft, inspectionFingerprint: preview.inspectionFingerprint, planFingerprint: preview.planFingerprint, trustConfirmed: true };
    expect((await services.onboarding.testLaunch(trust)).passed).toBe(true);
    await services.onboarding.apply({ ...trust, expectedRevision: preview.revision });
  }, 60000);
  afterAll(async () => {
    await services?.recording.close();
    if (priorHome === undefined) delete process.env.PHOTOSHOOT_HOME; else process.env.PHOTOSHOOT_HOME = priorHome;
    if (priorDisable === undefined) delete process.env.PHOTOSHOOT_DISABLE_DEMO; else process.env.PHOTOSHOOT_DISABLE_DEMO = priorDisable;
    // Retain real replay/baseline/diff artifacts for diagnosis and review.
    console.log("Recorder proof artifacts: " + home);
  });
  it("requires fresh launch authorization and starts a revisioned transient preview", async () => {
    const plan = await services.recording.plan("recorder-fixture", "main-view");
    const input = { projectId: plan.projectId, sceneId: plan.sceneId, viewport: plan.viewport, inspectionFingerprint: plan.inspectionFingerprint, planFingerprint: plan.planFingerprint, fileRevision: plan.fileRevision, trustConfirmed: true };
    await expect(services.recording.start({ ...input, trustConfirmed: false })).rejects.toMatchObject({ code: "TRUST_CONFIRMATION_REQUIRED" });
    await expect(services.recording.start({ ...input, planFingerprint: "stale" })).rejects.toMatchObject({ code: "LAUNCH_PLAN_CHANGED" });
    session = await services.recording.start(input);
    expect(session.frame?.image).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(session)).not.toContain("private-password");
    session = await services.recording.checkpoint(session.id, session.sequenceRevision, { id: "reader", name: "Reader" });
  });
  it("inspects and chooses a semantic selector, refuses stale/unreviewed actions, and records a real interaction", async () => {
    session = await services.recording.inspect(session.id, { frameRevision: session.frame!.revision, selector: '[data-testid="study"]' });
    const inspection = session.inspection!;
    expect(inspection.candidates[0]).toMatchObject({ kind: "testId", count: 1, actionable: true });
    expect(inspection.candidates.find(item => item.kind === "role")).toMatchObject({ count: 1, actionable: true });
    const choice = inspection.candidates.find(item => item.kind === "role")!;
    const input = { frameRevision: session.frame!.revision, sequenceRevision: session.sequenceRevision, reviewed: true, inspectionId: inspection.id, candidateId: choice.id, step: { action: "click" as const, selector: choice.selector } };
    await expect(services.recording.interact(session.id, { ...input, reviewed: false })).rejects.toMatchObject({ code: "INTERACTION_REVIEW_REQUIRED" });
    await expect(services.recording.interact(session.id, { ...input, frameRevision: 0 })).rejects.toMatchObject({ code: "STALE_FRAME" });
    session = await services.recording.inspect(session.id, { frameRevision: session.frame!.revision, selector: '[data-testid="study"]' });
    session = await services.recording.interact(session.id, { ...input, inspectionId: session.inspection!.id });
    expect(session.failure).toBeUndefined();
    expect(session.frame?.route).toBe("/#/study");
    session = await services.recording.checkpoint(session.id, session.sequenceRevision, { id: "study", name: "Study result" });
    const masked = await services.recording.inspect(session.id, { frameRevision: session.frame!.revision, x: 0.9, y: 0.9 });
    expect(JSON.stringify(masked)).not.toContain("private-password");
  });
  it("resets before replaying a selected prefix and saves only the reviewed configuration", async () => {
    session = await services.recording.replay(session.id, session.sequenceRevision, 0);
    expect(session.frame?.route).toBe("/");
    expect(session.appliedThrough).toBe(0);
    session = await services.recording.replay(session.id, session.sequenceRevision, session.steps.length);
    expect(session.frame?.route).toBe("/#/study");
    const preview = await services.recording.previewSave(session.id, session.sequenceRevision, { id: "recorded", name: "Recorded workflow", includeMobile: true });
    expect(preview.files).toHaveLength(7);
    expect(preview.files[0].current).toContain('"steps": []');
    await expect(services.recording.save(session.id, { ...preview, confirmed: true, allowOverwrite: false })).rejects.toMatchObject({ code: "OVERWRITE_CONFIRMATION_REQUIRED" });
    session = await services.recording.save(session.id, { ...preview, confirmed: true, allowOverwrite: true });
    expect(session.dirty).toBe(false);
    await services.recording.stop(session.id);
  });
  it("restarts the target for final capture, approves a real baseline, reproduces zero pixels, and detects a deliberate change", async () => {
    const first = await services.capture.runShot("recorder-fixture", "recorded-study");
    expect(first.status, first.error).toBe("passed");
    expect(first.comparison.baselineExists).toBe(false);
    const project = await services.projects.get("recorder-fixture");
    await services.runs.approve(project, first);
    const second = await services.capture.runShot("recorder-fixture", "recorded-study");
    expect(second.status, second.error).toBe("passed");
    expect(second.comparison.changedPixels).toBe(0);
    const targetFile = path.join(root, "server.mjs");
    await fs.writeFile(targetFile, (await fs.readFile(targetFile, "utf8")).replace("background:#bfdbfe", "background:#ef4444"));
    const changed = await services.capture.runShot("recorder-fixture", "recorded-study");
    expect(changed.status, changed.error).toBe("changed");
    expect(changed.comparison.changedPixels).toBeGreaterThan(0);
    await fs.writeFile(path.join(home, "proof.json"), JSON.stringify({ first, second, changed }, null, 2));
    console.log(JSON.stringify({ baseline: first.id, zero: second.comparison.changedPixels, changed: changed.comparison.changedPixels }));
  }, 120000);
  async function begin(recorder = services.recording) {
    const plan = await recorder.plan("recorder-fixture", "main-view");
    return recorder.start({ projectId: plan.projectId, sceneId: plan.sceneId, viewport: plan.viewport, inspectionFingerprint: plan.inspectionFingerprint, planFingerprint: plan.planFingerprint, fileRevision: plan.fileRevision, trustConfirmed: true });
  }
  it("limits simultaneous sessions and refuses sensitive fields and ambiguous selectors", async () => {
    const first = await begin();
    const second = await begin();
    try {
      await expect(begin()).rejects.toMatchObject({ code: "SESSION_LIMIT" });
      const inspected = await services.recording.inspect(first.id, { frameRevision: first.frame!.revision, selector: '[data-testid="private-entry"]' });
      expect(inspected.inspection).toMatchObject({ sensitive: true, candidates: [] });
      await expect(services.recording.edit(first.id, first.sequenceRevision, { kind: "insert", index: 1, step: { action: "fill", selector: '[data-testid="private-entry"]', value: "must-not-leak" } })).rejects.toMatchObject({ code: "SENSITIVE_ACTION" });
      const duplicate = await services.recording.inspect(first.id, { frameRevision: first.frame!.revision, selector: "button >> nth=1" });
      expect(duplicate.inspection!.candidates.find(c => c.kind === "role")).toMatchObject({ count: 2, actionable: false });
      expect(JSON.stringify(await services.recording.get(first.id))).not.toContain("must-not-leak");
    } finally { await services.recording.stop(first.id); await services.recording.stop(second.id); }
  });
  it("invalidates point fallbacks after a prefix edit and rejects external save conflicts", async () => {
    let current = await begin();
    const filename = path.join(root, ".photoshoot/scenes/main-view.json");
    const original = await fs.readFile(filename, "utf8");
    try {
      current = await services.recording.interact(current.id, { frameRevision: current.frame!.revision, sequenceRevision: current.sequenceRevision, reviewed: true, step: { action: "clickPoint", x: 0.95, y: 0.9, label: "Focus reader" } });
      current = await services.recording.edit(current.id, current.sequenceRevision, { kind: "insert", index: 0, step: { action: "wait", milliseconds: 0 } });
      current = await services.recording.replay(current.id, current.sequenceRevision, current.steps.length);
      expect(current.failure).toMatchObject({ stepIndex: 2 });
      current = await services.recording.replay(current.id, current.sequenceRevision, 2);
      current = await services.recording.edit(current.id, current.sequenceRevision, { kind: "replace", index: 2, frameRevision: current.frame!.revision, step: current.steps[2].step });
      current = await services.recording.replay(current.id, current.sequenceRevision, current.steps.length);
      expect(current.failure).toBeUndefined();
      const preview = await services.recording.previewSave(current.id, current.sequenceRevision);
      await fs.appendFile(filename, " ");
      await expect(services.recording.save(current.id, { ...preview, confirmed: true, allowOverwrite: true })).rejects.toMatchObject({ code: "CONFIGURATION_CHANGED" });
      expect(await fs.readFile(filename, "utf8")).toBe(original + " ");
    } finally { await fs.writeFile(filename, original); await services.recording.stop(current.id); }
  });
  it("retains a completed action when its next preview is changing", async () => {
    let current = await begin();
    try {
      current = await services.recording.inspect(current.id, { frameRevision: current.frame!.revision, selector: '[data-testid="live"]' });
      const choice = current.inspection!.candidates[0];
      current = await services.recording.interact(current.id, { frameRevision: current.frame!.revision, sequenceRevision: current.sequenceRevision, reviewed: true, inspectionId: current.inspection!.id, candidateId: choice.id, step: { action: "click", selector: choice.selector } });
      expect(current.steps).toHaveLength(2);
      expect(current.failure).toBeUndefined();
      expect(current.previewNotice).toMatch(/action completed/);
      await expect(services.recording.interact(current.id, { frameRevision: current.frame!.revision, sequenceRevision: current.sequenceRevision, reviewed: true, step: { action: "wait", milliseconds: 0 } })).rejects.toMatchObject({ code: "STALE_FRAME" });
      await new Promise(resolve => setTimeout(resolve, 6500));
      current = await services.recording.refresh(current.id);
      expect(current.previewNotice).toBeUndefined();
      expect(current.steps).toHaveLength(2);
    } finally { await services.recording.stop(current.id); }
  }, 20000);
  it("expires idle sessions and closes a browser during an absolute timeout", async () => {
    const idle = new RecordingService(services.projects, { maxSessions: 1, idleMs: 5000, absoluteMs: 60000 });
    const first = await begin(idle);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
    try { await idle.expire(); } finally { clock.mockRestore(); }
    await expect(idle.get(first.id)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    await idle.close();
    const bounded = new RecordingService(services.projects, { maxSessions: 1, idleMs: 60000, absoluteMs: 8000 });
    const second = await begin(bounded);
    try {
      await expect(bounded.interact(second.id, { frameRevision: second.frame!.revision, sequenceRevision: second.sequenceRevision, reviewed: true, step: { action: "wait", milliseconds: 20000 } })).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
    } finally { await bounded.close(); }
  }, 20000);

});
