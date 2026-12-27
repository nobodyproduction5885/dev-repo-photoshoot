import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const exists = filename => fs.access(filename).then(() => true, () => false);

function fixture(binary, helper) {
  const child = spawn(binary, [helper], { cwd: root, windowsHide: true, stdio: "pipe" });
  const lines = createInterface({ input: child.stdout });
  const waiting = []; const queued = []; let failure;
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(Error(`Fixture exit ${code}`)));
  });
  exited.catch(error => { failure = error; });
  lines.on("line", line => { const next = waiting.shift(); if (next) next(line); else queued.push(line); });
  const receive = async () => {
    if (failure) throw failure;
    let timer;
    try {
      return JSON.parse(await Promise.race([
        queued.length ? Promise.resolve(queued.shift()) : new Promise(resolve => waiting.push(resolve)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Fixture response timeout")), 15000); })
      ]));
    } finally { clearTimeout(timer); }
  };
  return { child, receive, async command(text) {
    child.stdin.write(text + "\n"); const response = await receive();
    if (response.ok === false) throw Error(`Fixture command failed: ${text}`);
    await sleep(200); return response;
  }, async close() {
    if (child.exitCode === null) { child.stdin.end("quit\n"); }
    let timer;
    try { await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Fixture cleanup timeout")), 5000); })]); }
    catch (error) { child.kill(); throw error; }
    finally { clearTimeout(timer); lines.close(); }
  } };
}

export async function runNativeQa({ origin, output, helper = path.join(root, "native/windows/bin/x64/photoshoot-wgc.exe") }) {
  assert.equal(process.platform, "win32");
  const checks = []; const reports = []; const witnesses = []; const failures = [];
  const check = (name, value = true) => { assert.ok(value, name); checks.push({ name, passed: true }); console.log("PASS " + name); };
  const projectId = "native-wgc-qa";
  const checkpointSessionId = "native-wgc-qa-session";
  const projectRoot = path.join(output, "native-project");
  const fixtureProcess = fixture(path.join(root, "native/windows/bin/x64/photoshoot-native-fixture.exe"), helper);
  const request = async (route, body, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(origin + route, { method, headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result)); return result;
  };
  const refused = async (route, body, code) => {
    const response = await fetch(origin + route, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const result = await response.json();
    assert.equal(response.ok, false, JSON.stringify(result));
    assert.equal(result.code, code, JSON.stringify(result));
    return result;
  };
  const capture = async (shot = "full") => {
    const report = await request(`/api/projects/${projectId}/shots/${shot}/run`, {});
    reports.push(report); return report;
  };
  const checkpointReports = [];
  let checkpointSequence = 0;
  let checkpointSessionStarted = false;
  const checkpoint = async (name, shot = "full") => {
    const result = await request(`/api/test-sessions/${checkpointSessionId}/checkpoints`, {
      checkpoint: name,
      shotId: shot
    });
    checkpointSequence += 1;
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.sessionId, checkpointSessionId);
    assert.equal(result.projectId, projectId);
    assert.equal(result.checkpoint, name);
    assert.equal(result.sequence, checkpointSequence);
    assert.equal(result.targetMode, "native-reviewed-window");
    checkpointReports.push(result);
    reports.push(result.report);
    return result;
  };
  const review = async () => {
    const found = await request(`/api/native/${projectId}/discover`, {});
    assert.equal(found.resolution, "unique"); assert.equal(found.windows.length, 1);
    assert.equal(found.windows[0].refusal, "OK");
    await request(`/api/native/${projectId}/review`, { discoveryId: found.discoveryId, hwnd: found.windows[0].hwnd, reviewConfirmed: true });
    return found;
  };
  const witnessedCapture = async phase => {
    await fixtureProcess.command("witness-start");
    try { return await capture(); }
    finally { witnesses.push({ phase, ...await fixtureProcess.command("witness-stop") }); }
  };
  const pixelAudit = async (filename, changed = false) => {
    const bytes = await fs.readFile(filename); const png = PNG.sync.read(bytes);
    assert.equal(png.width, 480); assert.equal(png.height, 320);
    let unexpected = 0;
    for (let y = 0; y < 320; y++) for (let x = 0; x < 480; x++) {
      let rgb = [16,32,48];
      if (x>=20&&x<220&&y>=20&&y<90) rgb=[45,120,180];
      if (x>=250&&x<460&&y>=20&&y<90) rgb=[240,192,64];
      if (x>=20&&x<300&&y>=120&&y<300) rgb=[36,160,120];
      if (x>=330&&x<410&&y>=210&&y<270) rgb=changed?[220,60,50]:[68,80,96];
      const i=(y*480+x)*4;
      if (png.data[i]!==rgb[0]||png.data[i+1]!==rgb[1]||png.data[i+2]!==rgb[2]||png.data[i+3]!==255) unexpected++;
    }
    assert.equal(unexpected, 0, "Every retained raw pixel belongs to the fixture");
    const bgra = Buffer.from(png.data);
    for (let i=0;i<bgra.length;i+=4) { bgra[i]=png.data[i+2]; bgra[i+2]=png.data[i]; }
    return { width: png.width, height: png.height, stride: png.width*4, byteLength: bgra.length,
      pngSha256: hash(bytes), rgbaSha256: hash(png.data), bgraSha256: hash(bgra), unexpectedPixels: unexpected };
  };
  const changedPixelsBetween = async (beforeFile, afterFile) => {
    const before = PNG.sync.read(await fs.readFile(beforeFile));
    const after = PNG.sync.read(await fs.readFile(afterFile));
    assert.equal(before.width, after.width); assert.equal(before.height, after.height);
    let changedPixels = 0;
    for (let i = 0; i < before.data.length; i += 4) {
      if (before.data[i] !== after.data[i] || before.data[i+1] !== after.data[i+1] ||
          before.data[i+2] !== after.data[i+2] || before.data[i+3] !== after.data[i+3]) changedPixels++;
    }
    return changedPixels;
  };
  const changedPixelRegions = async (beforeFile, afterFile) => {
    const before = PNG.sync.read(await fs.readFile(beforeFile));
    const after = PNG.sync.read(await fs.readFile(afterFile));
    assert.equal(before.width, after.width); assert.equal(before.height, after.height);
    const state = { x1: 330, y1: 210, x2: 410, y2: 270 };
    const button = { x1: 28, y1: 28, x2: 148, y2: 58 };
    const result = { total: 0, stateRegion: 0, invokeButtonRegion: 0, outsideExpectedRegions: 0 };
    for (let y = 0; y < before.height; y++) for (let x = 0; x < before.width; x++) {
      const i = (y * before.width + x) * 4;
      const differs = before.data[i] !== after.data[i] || before.data[i+1] !== after.data[i+1] ||
        before.data[i+2] !== after.data[i+2] || before.data[i+3] !== after.data[i+3];
      if (!differs) continue;
      result.total++;
      if (x >= state.x1 && x < state.x2 && y >= state.y1 && y < state.y2) result.stateRegion++;
      else if (x >= button.x1 && x < button.x2 && y >= button.y1 && y < button.y2) result.invokeButtonRegion++;
      else result.outsideExpectedRegions++;
    }
    return result;
  };
  let selected; let repeat; let changed; let occluded; let first; let rawAudit; let uiaInspection;
  let actionPreview; let actionExecution; let actionBefore; let actionAfter; let actionChangedPixels; let actionDiffRegions;
  let actionStateBefore; let actionStateAfter;
  try {
    check("fixture ready with passive hooks", (await fixtureProcess.receive()).hooksInstalled);
    check("packaged/source WGC support query", (await request("/api/native/support")).supported);
    await fs.mkdir(path.join(projectRoot, ".photoshoot", "scenes"), { recursive: true });
    await fs.mkdir(path.join(projectRoot, ".photoshoot", "shots"));
    await fs.mkdir(path.join(projectRoot, ".photoshoot", "packs"));
    const write = (name, data) => fs.writeFile(path.join(projectRoot, ".photoshoot", name), JSON.stringify(data, null, 2), { flag: "wx" });
    await write("project.json", { version: 1, id: projectId, name: "Native WGC QA", repositoryRoot: ".",
      target: { kind: "windows", selector: { executable: "photoshoot-native-fixture.exe", windowClass: "RepoPhotoshoot.NativeQA", title: "Repo Photoshoot native capture fixture" } } });
    await write("scenes/static.json", { version: 1, id: "static", name: "Static fixture", path: "", steps: [] });
    const shot = { version: 1, id: "full", name: "Full window", sceneId: "static", viewport: { width: 480, height: 320 },
      frame: { kind: "viewport" }, composition: { width: 480, height: 320, background: "#102030", padding: 0, radius: 0, shadow: false },
      validation: {}, output: { filename: "full.png", approvedDirectory: "approved" } };
    await write("shots/full.json", shot);
    await write("shots/crop.json", { ...shot, id: "crop", frame: { kind: "normalized", rect: { x: 0, y: 0, width: 0.5, height: 1 } }, output: { filename: "crop.png", approvedDirectory: "approved" } });
    await request("/api/projects/register", { root: projectRoot });
    const checkpointSession = await request("/api/test-sessions", {
      sessionId: checkpointSessionId,
      projectId,
      targetMode: "native-reviewed-window"
    });
    checkpointSessionStarted = true;
    check("external checkpoint session binds the registered Windows project",
      checkpointSession.schemaVersion === 1 &&
      checkpointSession.sessionId === checkpointSessionId &&
      checkpointSession.projectId === projectId &&
      checkpointSession.targetMode === "native-reviewed-window");

    const unreviewedCheckpoint = await checkpoint("unreviewed-refusal");
    check("external checkpoint fails closed before native review",
      unreviewedCheckpoint.report.status === "failed" &&
      /REVIEW_REQUIRED/.test(unreviewedCheckpoint.report.error ?? "") &&
      !await exists(unreviewedCheckpoint.report.artifacts.raw));

    const unreviewed = await capture();
    check("unreviewed capture refused with no raw output", unreviewed.status === "failed" && /REVIEW_REQUIRED/.test(unreviewed.error) && !await exists(unreviewed.artifacts.raw));
    await fixtureProcess.command("duplicate");
    const ambiguous = await request(`/api/native/${projectId}/discover`, {});
    check("ambiguous selector requires explicit review", ambiguous.resolution === "ambiguous" && ambiguous.windows.length === 2 && (await capture()).status === "failed");
    await fixtureProcess.command("unduplicate");
    selected = await review();
    first = await witnessedCapture("first-capture"); check("native first product capture", first.status === "passed");
    rawAudit = await pixelAudit(first.artifacts.raw);
    // The reviewed synthetic fixture is disposable and has no baseline.
    // Prove missing confirmation cannot approve it, then authorize only this
    // first unchanged fixture run. Never approve a real consumer or changed take.
    const baselinePath = path.join(projectRoot, "approved/full.png");
    check("synthetic fixture starts without an approved baseline", !await exists(baselinePath));
    await refused(`/api/runs/${first.id}/approve`, {}, "APPROVAL_CONFIRMATION_REQUIRED");
    check("unconfirmed native fixture approval writes no baseline", !await exists(baselinePath));
    const approval = await request(`/api/runs/${first.id}/approve`, { approvalConfirmed: true });
    check("explicit synthetic fixture approval writes the baseline", approval.approved === true && await exists(baselinePath));
    const baseline = await fs.readFile(baselinePath);
    repeat = await witnessedCapture("repeat-capture");
    check("native pipeline repeat has zero changed pixels", repeat.status === "passed" && repeat.comparison.changedPixels === 0 && repeat.comparison.baselineExists);
    for (const kind of ["raw", "framed", "final"]) check(`repeat ${kind} bytes identical`, (await fs.readFile(first.artifacts[kind])).equals(await fs.readFile(repeat.artifacts[kind])));

    const unchangedCheckpoint = await checkpoint("repeat-after-approval");
    check("external checkpoint reuses the shared comparison pipeline for unchanged state",
      unchangedCheckpoint.report.status === "passed" &&
      unchangedCheckpoint.report.comparison.baselineExists &&
      unchangedCheckpoint.report.comparison.changedPixels === 0);

    await fixtureProcess.command("change"); changed = await witnessedCapture("deliberate-change");
    check("deliberate change is detected and unapproved", changed.status === "changed" && changed.comparison.changedPixels > 0 && baseline.equals(await fs.readFile(path.join(projectRoot, "approved/full.png"))));
    await pixelAudit(changed.artifacts.raw, true);

    const changedCheckpoint = await checkpoint("deliberate-change");
    check("external checkpoint reports changed evidence without approving it",
      changedCheckpoint.report.status === "changed" &&
      changedCheckpoint.report.comparison.changedPixels > 0 &&
      baseline.equals(await fs.readFile(path.join(projectRoot, "approved/full.png"))));

    await fixtureProcess.command("restore"); await fixtureProcess.command("occlude");
    occluded = await witnessedCapture("occluded-capture");
    check("full occlusion leaves zero changed pixels", occluded.status === "passed" && occluded.comparison.changedPixels === 0);
    await pixelAudit(occluded.artifacts.raw); await fixtureProcess.command("unocclude");
    const cropped = await capture("crop");
    check("normalized framing uses selected-window pixels", cropped.status === "passed" && cropped.framePixels.width === 240 && cropped.framePixels.height === 320);
    for (const [command, restore, code] of [["minimize", "show", "MINIMIZED"], ["protect", "unprotect", "PROTECTED"], ["replace", null, "IDENTITY_MISMATCH"]]) {
      await review(); await fixtureProcess.command(command); const refusal = await capture();
      check(`${code} refusal has no raw/framed target output`, refusal.status === "failed" && refusal.error.includes(code) && !await exists(refusal.artifacts.raw) && !await exists(refusal.artifacts.framed));
      if (restore) await fixtureProcess.command(restore);
    }
    check("actual lower-integrity helper refuses higher-integrity fixture without pixels", (await fixtureProcess.command("low-integrity")).ok);

    await review();
    await fixtureProcess.command("uia-controls");
    await fixtureProcess.command("witness-start");
    try { uiaInspection = await request(`/api/native/${projectId}/inspect`, {}); }
    finally { witnesses.push({ phase: "uia-inspection", ...await fixtureProcess.command("witness-stop") }); }
    check("UIA inspection is bounded", uiaInspection.nodes.length > 0 && uiaInspection.nodes.length <= 128 && typeof uiaInspection.inspectionId === "string");
    const saveButton = uiaInspection.nodes.find(node => node.controlTypeName === "button" && node.name === "Save fixture");
    check("UIA surfaces semantic button identity", Boolean(saveButton?.automationId) && saveButton.patterns.invoke);
    const password = uiaInspection.nodes.find(node => node.password);
    check("UIA redacts password element text", Boolean(password) && password.name === "" && !JSON.stringify(uiaInspection).includes("fixture-secret"));
    check("UIA inspection is response-only portable semantics", !/"(?:hwnd|pid|created|integrity|executablePath|executableFileId|threadId)"/.test(JSON.stringify(uiaInspection)));

    await refused(`/api/native/${projectId}/action-preview`,
      { inspectionId: uiaInspection.inspectionId, nodeId: password.id, action: "invoke" }, "SENSITIVE_CONTROL");
    actionPreview = await request(`/api/native/${projectId}/action-preview`,
      { inspectionId: uiaInspection.inspectionId, nodeId: saveButton.id, action: "invoke" });
    check("Invoke preview is portable reviewed semantic evidence",
      actionPreview.action === "invoke" && actionPreview.transport === "win32-button-command" &&
      actionPreview.target.automationId === "1001" &&
      !/"(?:hwnd|pid|created|integrity|executablePath|executableFileId|threadId)"/.test(JSON.stringify(actionPreview)));
    await refused(`/api/native/${projectId}/action-execute`,
      { actionReviewId: actionPreview.actionReviewId, reviewConfirmed: false }, "REVIEW_REQUIRED");

    actionStateBefore = await fixtureProcess.command("state");
    check("fixture is unchanged before reviewed Invoke", actionStateBefore.changed === false);
    actionBefore = await capture();
    await fixtureProcess.command("witness-start");
    try {
      actionExecution = await request(`/api/native/${projectId}/action-execute`,
        { actionReviewId: actionPreview.actionReviewId, reviewConfirmed: true });
    } finally { witnesses.push({ phase: "uia-invoke", ...await fixtureProcess.command("witness-stop") }); }
    check("reviewed Invoke executes once",
      actionExecution.executed === true && actionExecution.action === "invoke" &&
      actionExecution.transport === "win32-button-command");
    await refused(`/api/native/${projectId}/action-execute`,
      { actionReviewId: actionPreview.actionReviewId, reviewConfirmed: true }, "ACTION_REVIEW_EXPIRED");

    const stateDeadline = Date.now() + 3000;
    do {
      actionStateAfter = await fixtureProcess.command("state");
      if (actionStateAfter.changed === true) break;
    } while (Date.now() < stateDeadline);
    check("reviewed Invoke reaches deterministic fixture state", actionStateAfter?.changed === true);

    actionAfter = await capture();
    actionChangedPixels = await changedPixelsBetween(actionBefore.artifacts.raw, actionAfter.artifacts.raw);
    actionDiffRegions = await changedPixelRegions(actionBefore.artifacts.raw, actionAfter.artifacts.raw);
    console.log(`INFO reviewed Invoke raw changed pixels: ${actionChangedPixels}`);
    console.log("INFO reviewed Invoke spatial diff: " + JSON.stringify(actionDiffRegions));
    check("Invoke changes exactly the deterministic fixture state",
      actionDiffRegions.total === 4800 &&
      actionDiffRegions.stateRegion === 4800 &&
      actionDiffRegions.invokeButtonRegion === 0 &&
      actionDiffRegions.outsideExpectedRegions === 0);
    check("Invoke result remains unapproved", baseline.equals(await fs.readFile(path.join(projectRoot, "approved/full.png"))));

    for (const witness of witnesses) {
      console.log("INFO native witness " + JSON.stringify(witness));
      check(`native witness ${witness.phase} keeps the reviewed target in the background`,
        witness.samples > 0 &&
        witness.targetForegroundSamples === 0 &&
        witness.targetForegroundEvents === 0 &&
        !witness.targetWasForeground);
      if (witness.phase === "uia-invoke") {
        check("native action phase emits no injected global mouse or keyboard input",
          witness.injectedKeyboardEvents === 0 &&
          witness.injectedMouseEvents === 0 &&
          witness.lowerIntegrityInjectedMouseEvents === 0);
      } else if (witness.injectedKeyboardEvents > 0 || witness.injectedMouseEvents > 0 ||
          witness.lowerIntegrityInjectedMouseEvents > 0) {
        console.log("INFO ambient injected input observed outside the action phase: " + JSON.stringify({
          phase: witness.phase,
          injectedKeyboardEvents: witness.injectedKeyboardEvents,
          injectedMouseEvents: witness.injectedMouseEvents,
          lowerIntegrityInjectedMouseEvents: witness.lowerIntegrityInjectedMouseEvents
        }));
      }
    }
    const helperSource = await fs.readFile(path.join(root, "native/windows/main.cpp"), "utf8");
    check("native action source uses bounded Win32 command notification without activation/input APIs",
      helperSource.includes("WM_COMMAND") &&
      helperSource.includes("BN_CLICKED") &&
      helperSource.includes("GetDlgCtrlID") &&
      helperSource.includes("BS_PUSHBUTTON") &&
      !helperSource.includes("invoke->Invoke()") &&
      !helperSource.includes("BM_CLICK,") &&
      !helperSource.includes("SetForegroundWindow(") &&
      !helperSource.includes("SetActiveWindow(") &&
      !helperSource.includes("SetFocus(") &&
      !helperSource.includes("SendInput(") &&
      !helperSource.includes("SetCursorPos(") &&
      !helperSource.includes("SetPhysicalCursorPos(") &&
      !helperSource.includes("mouse_event(") &&
      !helperSource.includes("keybd_event("));
    check("raw exact-pixel audit excludes unrelated content", rawAudit.unexpectedPixels === 0);
    for (const report of reports) {
      check("report excludes transient native identity", !/"(?:hwnd|pid|created|integrity|executablePath|executableFileId|threadId)"/.test(await fs.readFile(report.artifacts.report, "utf8")));
    }
  } catch (error) { failures.push(String(error)); throw error; }
  finally {
    if (checkpointSessionStarted) {
      try {
        const stopped = await request(`/api/test-sessions/${checkpointSessionId}`, undefined, "DELETE");
        check("external checkpoint session released",
          stopped.stopped === true &&
          stopped.sessionId === checkpointSessionId &&
          stopped.projectId === projectId &&
          stopped.checkpointsCaptured === checkpointSequence);
      } catch (error) { failures.push("Checkpoint cleanup: " + error); }
    }
    try { await request(`/api/native/${projectId}/review`, undefined, "DELETE"); check("helper review session released"); }
    catch (error) { failures.push("Helper cleanup: " + error); }
    try { await fixtureProcess.close(); check("owned native fixture exited", fixtureProcess.child.exitCode === 0); }
    catch (error) { failures.push("Fixture cleanup: " + error); }
    const evidence = { passed: failures.length === 0, method: "Real WGC via Repo Photoshoot API and shared capture pipeline", checks, failures,
      selected, rawAudit, uiaInspection, actionPreview, actionExecution, actionStateBefore, actionStateAfter, actionChangedPixels, actionDiffRegions,
      repeatChangedPixels: repeat?.comparison.changedPixels, deliberateChangedPixels: changed?.comparison.changedPixels,
      occlusionChangedPixels: occluded?.comparison.changedPixels, checkpointReports, witnesses, reports };
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, "native-qa.json"), JSON.stringify(evidence, null, 2));
    if (failures.length) process.exitCode = 1;
  }
  if (failures.length) throw Error("Native QA cleanup failed: " + failures.join("; "));
  return { checks: checks.length, repeatChangedPixels: repeat.comparison.changedPixels,
    deliberateChangedPixels: changed.comparison.changedPixels, actionChangedPixels,
    checkpointCount: checkpointReports.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = path.resolve(process.argv[3] || `.validation/native-${Date.now()}`);
  const origin = process.argv[2];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Usage: node scripts/qa-native-windows.mjs http://127.0.0.1:PORT OUTPUT");
  await runNativeQa({ origin, output });
}
