import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import readline from "node:readline";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { authenticatedQaFetch, withQaAuthority } from "./qa-authority-transport.mjs";
import { waitForOwnedShutdown } from "./qa-owned-shutdown.mjs";
import { runNativeQa } from "./qa-native-windows.mjs";
import { createStudioCloseSession, inspectStudioProcessIdentity, onceAsync, waitForStudioProcessExit, withinQaDeadline } from "./qa-package-lifecycle.mjs";
import { inspectPortableStudioIdentity } from "./qa-portable-identity.mjs";
import { acquireNativeStudioWitness } from "./qa-native-exit-witness.mjs";

// Current shared-authority package qualification. The historical recorder driver
// qualifies the frozen single-shell baseline and intentionally remains separate.
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Windows x64 required.");
const root = fileURLToPath(new URL("../", import.meta.url)), exec = promisify(execFile);
function argument(name) {
  const at = process.argv.indexOf(name), value = at < 0 ? undefined : process.argv[at + 1];
  if (!value || value.startsWith("--")) throw new Error("Missing " + name);
  return value;
}
const expected = argument("--expected-head"), executable = path.resolve(argument("--executable")), form = argument("--form");
if (!/^[a-f0-9]{40}$/.test(expected) || !["unpacked", "portable", "installed"].includes(form)) throw new Error("Exact head and unpacked|portable|installed form required.");
const git = async (...args) => (await exec("git.exe", args, { cwd: root, windowsHide: true, timeout: 30000 })).stdout.trim();
assert.equal(await git("rev-parse", "HEAD"), expected); assert.equal(await git("status", "--porcelain"), "");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const receipt = JSON.parse((await fs.readFile(path.join(root, "release/CANDIDATE-BUILD.json"), "utf8")).replace(/^\uFEFF/, ""));
assert.equal(receipt.sourceHead, expected); assert.equal(receipt.worktreeClean, true);
const artifact = receipt.artifacts.find(item => item.kind === (form === "portable" ? "portable" : "unpacked"));
assert.ok(artifact); const executableBytes = await fs.readFile(executable);
assert.equal(executableBytes.length, artifact.bytes); assert.equal(hash(executableBytes), artifact.sha256);

const output = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-roadmap-package-")), home = path.join(output, "home");
const checks = [], errors = [], shutdownProofs = [], studioExitProofs = [], wrapperExitProofs = [];
const systemRoot = process.env.SystemRoot || "C:\\Windows";
const powershell = path.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
const comspec = path.join(systemRoot, "System32/cmd.exe");
const env = { ...process.env, PATH: path.join(systemRoot, "System32") + ";" + systemRoot,
  PHOTOSHOOT_HOME: home, PHOTOSHOOT_RUNS_DIR: path.join(home, "runs") };
for (const name of ["ELECTRON_RUN_AS_NODE", "PHOTOSHOOT_API_TOKEN", "PHOTOSHOOT_API_PORT", "PHOTOSHOOT_STATIC_DIR", "PHOTOSHOOT_NATIVE_HELPER", "PHOTOSHOOT_DEV_URL", "PHOTOSHOOT_DISABLE_DEMO", "PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR", "PORTABLE_EXECUTABLE_APP_FILENAME"]) delete env[name];
let app, endpoint, recordingId, blocker;
// Per-launch single-flight close, including the portable wrapper. A timed-out
// Playwright close may still be running; cleanup must join, never reissue it.
const studioClosures = new WeakMap();
const studioDiagnostics = [];
const cleanupFailures = [];
let primaryFailure;
const rendererErrors = [];
const reportPath = path.join(output, "roadmap-package-qa.json");
const progressPath = path.join(output, "qa-progress.json");
let phase = "starting", failurePhase = null, reportWritten = false;
// The package-stage parent has a 600-second deadline. This 480-second guard
// saves a failed receipt and exits ONLY this QA runner, leaving any owned
// Studio or authority untouched for explicit owner reconciliation.
const absoluteWatchdog = setTimeout(() => {
  if (reportWritten) return;
  const report = {
    schemaVersion: 1, kind: "repo-photoshoot.roadmap-package-qa", passed: false,
    expectedHead: expected, form, executable, output, checks,
    errors: [...errors, "QA_ABSOLUTE_DEADLINE: unfinished after 480000ms during " + phase + "; owned child and authority cleanup are unverified."],
    shutdownProofs, studioExitProofs, wrapperExitProofs, rendererErrors, failurePhase: phase, watchdogExpired: true, cleanupVerified: false
  };
  void fs.writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
    .catch(error => console.error("QA deadline receipt write failed:", error.code ?? "UNKNOWN"))
    .finally(() => {
      console.error("QA_ABSOLUTE_DEADLINE: retained QA state requires owner review; no child was force-stopped.");
      process.exit(1);
    });
}, 480000);
async function markPhase(next) {
  phase = next;
  await fs.writeFile(progressPath, JSON.stringify({
    schemaVersion: 1, kind: "repo-photoshoot.package-qa-progress",
    expectedHead: expected, form, phase, updatedAtUtc: new Date().toISOString()
  }, null, 2) + "\n");
}
function check(name, condition = true) { assert.ok(condition, name); checks.push({ name, passed: true }); console.log("PASS " + name); }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, label, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await predicate()) return; await delay(150); }
  throw new Error("Timed out: " + label);
}
async function census() {
  try {
    const result = await exec(powershell, ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,@{n='CreationDate';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress"], { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    const rows = JSON.parse(result.stdout); return rows === null ? [] : Array.isArray(rows) ? rows : [rows];
  } catch {
    // Never include execFile's command/output or unrelated census rows in a receipt.
    throw Object.assign(Error("STUDIO_CENSUS_FAILED: Windows process identity could not be observed."), { code: "STUDIO_CENSUS_FAILED" });
  }
}
function descendantsFromRows(rows, pid) {
  const ids = new Set([Number(pid)]);
  for (let i = 0; i < 16; i++) {
    for (const row of rows) if (ids.has(Number(row.ParentProcessId))) ids.add(Number(row.ProcessId));
  }
  return rows.filter(row => ids.has(Number(row.ProcessId)));
}
async function descendants(pid) { return descendantsFromRows(await census(), pid); }
async function portOpen(origin) {
  return new Promise(resolve => {
    const socket = net.connect({ host: "127.0.0.1", port: Number(new URL(origin).port) });
    let settled = false;
    const done = value => { if (settled) return; settled = true; socket.destroy(); resolve(value); };
    socket.once("connect", () => done(true)); socket.once("error", error => done(error.code !== "ECONNREFUSED"));
    socket.setTimeout(1000, () => done(true));
  });
}
async function request(route, body, method, timeoutMs = 180000) {
  assert.ok(endpoint, "known isolated authority required");
  const response = await authenticatedQaFetch(endpoint)(endpoint.origin + route, {
    method: method ?? (body === undefined ? "GET" : "POST"), signal: AbortSignal.timeout(timeoutMs),
    headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const value = await response.json(); assert.ok(response.ok, value.error ?? route); return value;
}
async function freePort() {
  return new Promise((resolve, reject) => { const server = net.createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(error => error ? reject(error) : resolve(port)); }); });
}
function identityError(identity) {
  const code = "STUDIO_IDENTITY_" + identity.classification.replaceAll("-", "_").toUpperCase();
  return Object.assign(Error(code + ": Exact launched process identity required."), { code });
}
function errorCode(error, fallback) {
  return typeof error?.code === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(error.code) ? error.code : fallback;
}
async function writeStudioDiagnostics() {
  await fs.writeFile(path.join(output, "studio-close-diagnostic.json"), JSON.stringify({
    schemaVersion: 2, kind: "repo-photoshoot.qa-studio-close-diagnostic",
    expectedHead: expected, form, launches: studioDiagnostics
  }, null, 2) + "\n");
}
async function verifyDebugListener(port, child, previous, previousStudio) {
  // A free-port probe is not ownership. Verify the live listener before CDP
  // connection or any UI access; portable may own it through its child tree.
  const rows = await census();
  const identity = inspectStudioProcessIdentity({ child, executable, rows, previous });
  if (!identity.passed) throw identityError(identity);
  const eligible = rows.filter(row => row.ProcessId === child.pid);
  let listeners;
  try {
    const result = await exec(powershell, ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; Get-NetTCPConnection -State Listen -LocalPort " + port + " -ErrorAction Stop | Select-Object LocalAddress,OwningProcess | ConvertTo-Json -Compress"], { windowsHide: true, timeout: 15000 });
    const parsed = JSON.parse(result.stdout); listeners = Array.isArray(parsed) ? parsed : [parsed];
  } catch { throw Object.assign(Error("STUDIO_DEBUG_LISTENER_UNAVAILABLE"), { code: "STUDIO_DEBUG_LISTENER_UNAVAILABLE" }); }
  if (form === "portable") {
    const portable = inspectPortableStudioIdentity({ wrapper: child, executable, rows, listeners,
      previousWrapper: previous, previousStudio });
    if (!portable.passed) throw Object.assign(identityError(portable), { portableIdentity: portable });
    return { identity: portable, rows };
  }
  if (!listeners.length || listeners.some(row => !["127.0.0.1", "::1"].includes(row?.LocalAddress) ||
      !eligible.some(process => Number(process.ProcessId) === Number(row.OwningProcess) && process.ExecutablePath && process.CreationDate))) {
    throw Object.assign(Error("STUDIO_DEBUG_LISTENER_NOT_OWNED"), { code: "STUDIO_DEBUG_LISTENER_NOT_OWNED" });
  }
  return { identity, rows };
}
async function resolveNativePowerShell() {
  // Host QA tooling only; packaged application/runtime PATH remains unchanged.
  try {
    const selected = process.env.PHOTOSHOOT_QA_PWSH || (await exec(powershell,
      ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; (Get-Command pwsh.exe -CommandType Application -ErrorAction Stop).Source"],
      { windowsHide: true, timeout: 15000 })).stdout.trim();
    if (!path.isAbsolute(selected) || path.basename(selected).toLowerCase() !== "pwsh.exe" || !(await fs.stat(selected)).isFile()) throw Error();
    return selected;
  } catch { throw Object.assign(Error("NATIVE_WITNESS_PWSH_UNAVAILABLE"), { code: "NATIVE_WITNESS_PWSH_UNAVAILABLE" }); }
}
async function launch(extra = {}) {
  const userData = path.join(output, "studio-data");
  const port = await freePort();
  const nativePowerShell = form === "portable" ? await resolveNativePowerShell() : undefined;
  // Playwright Electron launch on Windows returns a cmd.exe wrapper. Reuse
  // the existing direct portable transport for every form: unpacked/installed
  // ChildProcess PID and native exit code now belong to the exact Studio EXE.
  const child = spawn(executable, ["--remote-debugging-port=" + port, "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + userData], { env: { ...env, ...extra }, shell: false, windowsHide: true, stdio: "ignore" });
  let failure, browser;
  child.once("error", () => { failure = Object.assign(Error("STUDIO_LAUNCH_FAILED"), { code: "STUDIO_LAUNCH_FAILED" }); });
  app = { process: () => child, close: async () => {
    if (!browser) throw Object.assign(Error("STUDIO_CLOSE_CONNECTION_UNAVAILABLE"), { code: "STUDIO_CLOSE_CONNECTION_UNAVAILABLE" });
    const cdp = await browser.newBrowserCDPSession();
    try { await cdp.send("Browser.close"); }
    finally { await browser.close(); } // CDP transport disposal, not another quit request.
  } };
  const current = app;
  const diagnostic = { launch: studioDiagnostics.length + 1, processRole: form === "portable" ? "portable-unverified" : "studio", identity: [], lifecycle: null };
  studioDiagnostics.push(diagnostic);
  let launchIdentity, authorityIdentity, launchFailure, portableIdentity, nativeWitness, wrapperOwned = [];
  // The wrapper remains a real ChildProcess. The portable Studio status comes
  // exclusively from the separately acquired Windows handle, never this child.
  const studioProcess = form === "portable" ? {
    get pid() { return nativeWitness?.child.pid; },
    get exitCode() { return nativeWitness?.child.exitCode ?? null; },
    get signalCode() { return nativeWitness?.child.signalCode ?? null; }
  } : child;
  const session = createStudioCloseSession({ child: studioProcess, census, requestClose: () => current.close(),
    exitFailure: () => nativeWitness?.failure(),
    prepare: async () => {
      if (launchFailure) throw launchFailure;
      let before = await withinQaDeadline("studio-preclose-process-census", census, 15000);
      const identity = inspectStudioProcessIdentity({ child, executable, rows: before, previous: launchIdentity?.observed });
      diagnostic.identity.push({ stage: "pre-close", atUtc: new Date().toISOString(), ...identity });
      if (!launchIdentity?.passed) throw identityError(launchIdentity ?? { classification: "launch-unverified" });
      if (!identity.passed) throw identityError(identity);
      if (form === "portable") {
        if (!nativeWitness?.evidence.ready) throw Object.assign(Error("PORTABLE_STUDIO_EXIT_UNVERIFIED"), { code: "PORTABLE_STUDIO_EXIT_UNVERIFIED" });
        if (nativeWitness.failure()) throw nativeWitness.failure();
        let verified;
        try { verified = await verifyDebugListener(port, child, launchIdentity.observed, portableIdentity.studio); }
        catch (error) {
          if (error.portableIdentity) diagnostic.identity.push({ stage: "portable-pre-close-refused", ...error.portableIdentity });
          throw error;
        }
        before = verified.rows;
        diagnostic.identity.push({ stage: "portable-pre-close", ...verified.identity });
        const studioIdentity = inspectStudioProcessIdentity({ child: studioProcess, executable: portableIdentity.studio.ExecutablePath,
          rows: before, previous: portableIdentity.studio });
        if (!studioIdentity.passed) throw identityError(studioIdentity);
      }
      const authorityRow = before.find(row => Number(row.ProcessId) === Number(endpoint?.pid));
      if (!authorityIdentity || !authorityRow?.ExecutablePath || authorityRow.CreationDate !== authorityIdentity.CreationDate ||
          authorityRow.ExecutablePath !== authorityIdentity.ExecutablePath || authorityRow.ProcessId === studioProcess.pid) {
        throw Object.assign(Error("STUDIO_AUTHORITY_IDENTITY_UNAVAILABLE: Cannot exclude detached authority."), { code: "STUDIO_AUTHORITY_IDENTITY_UNAVAILABLE" });
      }
      const excluded = new Set(descendantsFromRows(before, endpoint.pid).map(row => Number(row.ProcessId)));
      wrapperOwned = descendantsFromRows(before, child.pid).filter(row => !excluded.has(Number(row.ProcessId)));
      const owned = descendantsFromRows(before, studioProcess.pid).filter(row => !excluded.has(Number(row.ProcessId)));
      if (!owned.some(row => Number(row.ProcessId) === studioProcess.pid) || wrapperOwned.length > 512 ||
          wrapperOwned.some(row => !row.ExecutablePath || !row.CreationDate)) {
        throw Object.assign(Error("STUDIO_OWNERSHIP_UNAVAILABLE: Bounded identified Studio tree required."), { code: "STUDIO_OWNERSHIP_UNAVAILABLE" });
      }
      await writeStudioDiagnostics();
      return owned;
    },
    writeDiagnostic: async observation => { diagnostic.lifecycle = observation;
      if (nativeWitness) diagnostic.nativeWitness = nativeWitness.evidence;
      await writeStudioDiagnostics(); }
  });
  studioClosures.set(current, { session, diagnostic, nativeEvidence: () => nativeWitness?.evidence,
    observeWrapperExit: onceAsync(async () => {
      if (form !== "portable") return;
      try {
        const proof = await waitForStudioProcessExit({ child, owned: wrapperOwned, census, label: "portable-wrapper-close", timeoutMs: 10000 });
        if (await portOpen(`http://127.0.0.1:${port}`)) throw Object.assign(Error("STUDIO_DEBUG_PORT_RESIDUE"), { code: "STUDIO_DEBUG_PORT_RESIDUE" });
        diagnostic.wrapperExit = proof;
        wrapperExitProofs.push({ ...proof, processRole: "portable-launcher", launch: diagnostic.launch, debugPortOpen: false });
      } catch (error) {
        diagnostic.wrapperFailure = { code: errorCode(error, "PORTABLE_WRAPPER_CLOSE_FAILED"),
          processId: child.pid, exitCode: child.exitCode, signalCode: child.signalCode };
        throw error;
      } finally {
        try { await writeStudioDiagnostics(); } catch { session.state.diagnosticWriteFailed = true; }
      }
    }) });
  try {
    launchIdentity = inspectStudioProcessIdentity({ child, executable, rows: await census() });
    diagnostic.identity.push({ stage: "launch", atUtc: new Date().toISOString(), ...launchIdentity });
    await writeStudioDiagnostics();
    if (!launchIdentity.passed) throw identityError(launchIdentity);
    await waitFor(async () => {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null) throw identityError({ classification: "unexpected-exit" });
      return portOpen(`http://127.0.0.1:${port}`);
    }, "Studio debugging listener", 90000);
    const verified = await verifyDebugListener(port, child, launchIdentity.observed);
    if (form === "portable") {
      portableIdentity = verified.identity;
      diagnostic.identity.push({ stage: "portable-launch", ...portableIdentity });
      await writeStudioDiagnostics();
      const unpacked = receipt.artifacts.find(item => item.kind === "unpacked");
      const nativeBytes = await fs.readFile(portableIdentity.studio.ExecutablePath);
      assert.equal(nativeBytes.length, unpacked?.bytes); assert.equal(hash(nativeBytes), unpacked?.sha256);
      const payloadSha256 = await resourceIdentity(path.join(path.dirname(portableIdentity.studio.ExecutablePath), "resources"));
      assert.equal(payloadSha256, await resourceIdentity(path.join(root, "release/win-unpacked/resources")));
      diagnostic.extractedPackage = { bytes: nativeBytes.length, sha256: hash(nativeBytes), payloadSha256 };
      // Durable per-monitor log preserves late exit evidence after driver failure;
      // a late observation never changes the failed primary close deadline.
      const evidencePath = path.join(output, `studio-native-exit-${diagnostic.launch}.jsonl`);
      nativeWitness = await acquireNativeStudioWitness({ identity: portableIdentity.studio, powershell: nativePowerShell, evidencePath });
      diagnostic.nativeWitness = nativeWitness.evidence;
      await writeStudioDiagnostics();
      await verifyDebugListener(port, child, launchIdentity.observed, portableIdentity.studio);
    }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  } catch (error) {
    launchFailure = error;
    diagnostic.launchFailure = errorCode(error, "STUDIO_LAUNCH_OBSERVATION_FAILED");
    if (error.witnessEvidence) diagnostic.nativeWitness = error.witnessEvidence;
    if (error.portableIdentity) diagnostic.identity.push({ stage: "portable-refused", ...error.portableIdentity });
    try { await writeStudioDiagnostics(); } catch { session.state.diagnosticWriteFailed = true; }
    throw error;
  }
  const context = browser.contexts()[0], page = context.pages()[0] ?? await context.waitForEvent("page");
  page.on("pageerror", error => rendererErrors.push(error.message));
  await page.getByRole("button", { name: "Record workflow", exact: true }).waitFor({ timeout: 90000 });
  let observed;
  await waitFor(async () => {
    try { observed = JSON.parse(await fs.readFile(path.join(home, "authority.json"), "utf8")); return true; }
    catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return false; throw error; }
  }, "authority descriptor");
  assert.equal(new URL(page.url()).origin, observed.origin);
  if (endpoint) assert.equal(observed.instanceId, endpoint.instanceId, "UI reconnects to the same authority");
  endpoint = observed;
  const authorityRows = await census();
  const authority = authorityRows.find(row => Number(row.ProcessId) === Number(endpoint.pid));
  if (!authority?.ExecutablePath || !authority.CreationDate || authority.ProcessId === studioProcess.pid) {
    throw Object.assign(Error("STUDIO_AUTHORITY_IDENTITY_UNAVAILABLE"), { code: "STUDIO_AUTHORITY_IDENTITY_UNAVAILABLE" });
  }
  authorityIdentity = { ProcessId: authority.ProcessId, ExecutablePath: authority.ExecutablePath, CreationDate: authority.CreationDate };
  const identity = await request("/api/platform/identity"); assert.equal(identity.instanceId, endpoint.instanceId);
  return page;
}
async function closeStudio({ cleanup = false } = {}) {
  const current = app;
  if (!current) return;
  const stage = cleanup ? "cleanup-studio-close" : "studio-close";
  await markPhase(stage);
  const lifecycle = studioClosures.get(current), session = lifecycle?.session;
  if (!session) throw Error("STUDIO_OWNERSHIP_UNAVAILABLE: Missing launch-bound close state.");
  try {
    const proof = await session.close({ stage, timeoutMs: cleanup ? 10000 : 15000 });
    await lifecycle.observeWrapperExit();
    const nativeEvidence = lifecycle.nativeEvidence();
    if (form === "portable" && (!nativeEvidence?.ready || nativeEvidence.exit?.exitCode !== 0 ||
        nativeEvidence.failureCode || nativeEvidence.monitorExit?.exitCode !== 0))
      throw Object.assign(Error("PORTABLE_STUDIO_EXIT_UNVERIFIED"), { code: "PORTABLE_STUDIO_EXIT_UNVERIFIED" });
    lifecycle.diagnostic.processRole = "studio";
    lifecycle.diagnostic.nativeWitness = nativeEvidence;
    await writeStudioDiagnostics();
    studioExitProofs.push({ ...proof, stage, closeInvocations: session.state.invocations,
      processRole: "studio", nativeWitness: nativeEvidence, closeOutcome: session.state.outcome });
    if (app === current) app = undefined;
  } catch (error) {
    // An observer failure must not discard independent wrapper evidence. Join
    // its one bounded observation without sending another graceful request or
    // replacing the native failure with a cleanup failure.
    if (session.state.invocations > 0) {
      try { await lifecycle.observeWrapperExit(); }
      catch (wrapperError) {
        lifecycle.diagnostic.wrapperObservationFailure = errorCode(wrapperError, "PORTABLE_WRAPPER_CLOSE_FAILED");
      }
    }
    throw error;
  } finally {
    try { await writeStudioDiagnostics(); } catch { session.state.diagnosticWriteFailed = true; }
    if (session.state.diagnosticWriteFailed && !errors.includes("Studio close diagnostic write failed; inspect retained QA root."))
      errors.push("Studio close diagnostic write failed; inspect retained QA root.");
  }
}
async function stopAuthority() {
  if (!endpoint) return;
  const owned = await withinQaDeadline("authority-process-census", () => descendants(endpoint.pid), 15000);
  if (!owned.some(row => row.ProcessId === endpoint.pid)) throw new Error("Lost authority process identity before shutdown.");
  await request("/api/platform/stop", { instanceId: endpoint.instanceId, confirmed: true }, undefined, 15000);
  const proof = await waitForOwnedShutdown({ owned, census, isApiPortOpen: () => portOpen(endpoint.origin), timeoutMs: 20000, pollMs: 250 });
  shutdownProofs.push({ ...proof, remaining: proof.remaining.map(row => ({ pid: row.ProcessId, executable: path.basename(row.ExecutablePath ?? ""), created: row.CreationDate })) });
  check("explicit authority stop naturally closes owned processes and TCP port", proof.passed);
  for (const name of ["authority.json", "authority.lock.json"]) await assert.rejects(fs.stat(path.join(home, name)), { code: "ENOENT" });
  endpoint = undefined;
}
async function resourceIdentity(directory) {
  const records = [], pending = [""]; let entries = 0;
  while (pending.length) {
    const relative = pending.pop();
    for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
      if (++entries > 8192 || entry.isSymbolicLink()) throw new Error("Unbounded or linked package resource tree.");
      const item = path.join(relative, entry.name);
      if (entry.isDirectory()) pending.push(item);
      else if (entry.isFile()) records.push([item.split(path.sep).join("/"), hash(await fs.readFile(path.join(directory, item)))]);
      else throw new Error("Unexpected package resource entry.");
    }
  }
  records.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return hash(Buffer.from(JSON.stringify(records)));
}
async function launcherClients(runtimeDirectory, projectId) {
  const cli = await exec(comspec, ["/d", "/s", "/c", "call .\\repo-photoshoot.cmd service status"], { cwd: runtimeDirectory, env, windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
  const status = JSON.parse(cli.stdout);
  check("installed CLI launcher uses the existing authority and does not print its token", status.instanceId === endpoint.instanceId && status.pid === endpoint.pid && !Object.hasOwn(status, "token"));
  const child = spawn(comspec, ["/d", "/s", "/c", "call .\\repo-photoshoot-mcp.cmd"], { cwd: runtimeDirectory, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(); let id = 0, stderr = "";
  const rejectAll = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.once("error", rejectAll); child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-16000); });
  child.once("exit", () => rejectAll(new Error("MCP launcher exited: " + stderr)));
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", line => { try { const value = JSON.parse(line), item = pending.get(value.id); if (!item) return; pending.delete(value.id); clearTimeout(item.timer); value.error ? item.reject(new Error(JSON.stringify(value.error))) : item.resolve(value.result); } catch (error) { rejectAll(error); } });
  const rpc = (method, params) => new Promise((resolve, reject) => { const key = ++id; const timer = setTimeout(() => { pending.delete(key); reject(new Error("MCP request deadline")); }, 15000); pending.set(key, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: key, method, params }) + "\n"); });
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "package-qa", version: "1" } });
    const result = await rpc("tools/call", { name: "photoshoot_list_projects", arguments: {} });
    check("installed MCP launcher sees the same service-owned project", JSON.parse(result.content[0].text).some(project => project.id === projectId));
  } finally {
    child.stdin.end();
    await waitFor(async () => child.exitCode !== null || child.signalCode !== null, "MCP launcher cleanup"); lines.close(); assert.equal(child.exitCode, 0);
  }
  check("MCP launcher exit preserves the authority", (await request("/api/platform/identity")).instanceId === endpoint.instanceId);
}
try {
  await markPhase("preflight");
  const portableName = receipt.artifacts.find(item => item.kind === "portable")?.fileName.toLowerCase();
  check("no unrelated Photoshoot instance is running", !(await census()).some(row => row.Name?.toLowerCase() === "repo photoshoot.exe" ||
    (portableName && row.Name?.toLowerCase() === portableName) || /[\\/]Repo Photoshoot\.exe$/i.test(row.ExecutablePath ?? "")));
  blocker = net.createServer(socket => socket.end());
  const occupied = await new Promise((resolve, reject) => { blocker.once("error", error => error.code === "EADDRINUSE" ? resolve(true) : reject(error)); blocker.listen(5190, "127.0.0.1", () => resolve(true)); });
  check("fixed historical port is occupied", occupied);
  await markPhase("initial-studio-launch");
  let page = await launch();
  check("authority allocates a different loopback port", new URL(endpoint.origin).port !== "5190");
  const snapshot = await request("/api/snapshot"), project = snapshot.selected;
  check("bundled demo is real and outside ASAR", project.root.includes("app.asar.unpacked") && (await fs.stat(project.root)).isDirectory());
  const processRow = (await census()).find(row => row.ProcessId === endpoint.pid);
  check("authority runs from packaged Electron with no global Node on PATH", /[\\/]Repo Photoshoot\.exe$/i.test(processRow?.ExecutablePath ?? ""));
  const runtimeDirectory = path.dirname(processRow.ExecutablePath), resources = path.join(runtimeDirectory, "resources");
  const payloadSha256 = await resourceIdentity(resources);
  check("running package resources match the exact unpacked candidate bytes", payloadSha256 === await resourceIdentity(path.join(root, "release/win-unpacked/resources")));
  await fs.writeFile(path.join(output, "package-identity.json"), JSON.stringify({ expectedHead: expected, form, executableSha256: hash(executableBytes), payloadSha256, candidate: receipt }, null, 2));
  if (form === "portable") check("portable authority runs from a durable cache outside extraction", runtimeDirectory.startsWith(path.join(home, "portable-runtimes") + path.sep));
  await launcherClients(runtimeDirectory, project.manifest.id);
  const second = spawn(executable, ["--user-data-dir=" + path.join(output, "studio-data")], { env, windowsHide: true, stdio: "ignore" });
  let secondError; second.once("error", error => { secondError = error; });
  await waitFor(async () => { if (secondError) throw secondError; return second.exitCode !== null || second.signalCode !== null; }, "second instance exit");
  check("second Studio launch reuses one authority", second.exitCode === 0 && (await request("/api/health")).pid === endpoint.pid);
  const report = await request(`/api/projects/${project.manifest.id}/shots/${project.shots[0].id}/run`, {});
  check("packaged demo uses bundled runtime", report.status === "passed");
  const plan = await request(`/api/projects/${project.manifest.id}/recording-plan`, { sceneId: project.scenes[0].id });
  const recording = await request("/api/recordings", { projectId: plan.projectId, sceneId: plan.sceneId, viewport: plan.viewport, inspectionFingerprint: plan.inspectionFingerprint, planFingerprint: plan.planFingerprint, fileRevision: plan.fileRevision, trustConfirmed: true });
  recordingId = recording.id; check("packaged recorder produces a revisioned preview", Boolean(recording.frame?.image?.startsWith("data:image/png;base64,")) && !recording.failure);
  await markPhase("visual-assets-hit-test");
  const launchers = await withinQaDeadline("visual-assets-hit-test", () => page.evaluate(() => {
    const assets = document.querySelector(".photoshoot-assets-launcher");
    const points = document.querySelector(".point-studio-launcher");
    if (!(assets instanceof HTMLButtonElement) || !(points instanceof HTMLButtonElement)) return { clear: false };
    const a = assets.getBoundingClientRect(), p = points.getBoundingClientRect();
    const owner = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
    return { clear: a.width > 0 && a.height > 0 && p.width > 0 && p.height > 0 &&
      a.top >= 0 && a.right <= window.innerWidth && a.bottom <= p.top - 12 &&
      (owner === assets || assets.contains(owner)) };
  }), 15000);
  await markPhase("visual-assets-launcher-screenshot");
  await withinQaDeadline("visual-assets-launcher-screenshot", () => page.screenshot({ path: path.join(output, "launchers-before-assets.png"), timeout: 15000 }), 20000);
  await markPhase("visual-assets-launcher-screenshot-saved");
  check("Visual assets launcher is visible, separated from Point Studio, and pointer-unobstructed", launchers.clear);
  await markPhase("visual-assets-click");
  await withinQaDeadline("visual-assets-click", () => page.getByRole("button", { name: "Visual assets", exact: true }).click({ timeout: 15000 }), 20000);
  await markPhase("visual-assets-dialog-wait");
  const assetDialog = page.getByRole("dialog", { name: "Repository visual assets", exact: true });
  await withinQaDeadline("visual-assets-dialog-wait", () => assetDialog.waitFor({ timeout: 15000 }), 20000);
  await markPhase("visual-assets-modal-hit-test");
  const modalAbovePointStudio = await withinQaDeadline("visual-assets-modal-hit-test", () => page.evaluate(() => {
    const points = document.querySelector(".point-studio-launcher");
    if (!(points instanceof HTMLButtonElement)) return false;
    const box = points.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(".photoshoot-assets-overlay") !== null;
  }), 15000);
  check("Visual assets modal covers the fixed Point Studio launcher", modalAbovePointStudio);
  await markPhase("visual-assets-workspace-visibility");
  // App mounts the dialog shell before its lazy workspace and asynchronous
  // projects.list/profiles.list/projects.get fetches complete. isVisible()
  // alone is a one-shot check and must not be used as a readiness wait.
  const verifyButton = assetDialog.getByRole("button", { name: "Verify without approval", exact: true });
  try {
    await withinQaDeadline("visual-assets-workspace-visibility",
      () => verifyButton.waitFor({ state: "visible", timeout: 30000 }), 35000);
  } catch (error) {
    // Retain only structural diagnostics, never project names, URL fields,
    // API credentials, or the unredacted contents of an error alert.
    try {
      const readiness = await withinQaDeadline("visual-assets-readiness-diagnostic", () => page.evaluate(() => {
        const overlay = document.querySelector(".photoshoot-assets-overlay");
        const panel = overlay?.querySelector(".photoshoot-assets-panel");
        const selects = overlay?.querySelectorAll("select");
        return {
          dialogPresent: Boolean(overlay),
          workspaceMounted: Boolean(panel),
          loadingFallbackPresent: Boolean(overlay?.textContent?.includes("Loading visual asset workspace")),
          errorAlertPresent: Boolean(overlay?.querySelector('[role="alert"]')),
          packEditorPresent: Boolean(overlay?.querySelector(".asset-columns")),
          repositoryOptionCount: selects?.[0]?.options?.length ?? 0,
          verifyButtonPresent: Boolean(overlay && Array.from(overlay.querySelectorAll("button"))
            .some(button => button.textContent?.trim() === "Verify without approval"))
        };
      }), 5000);
      await fs.writeFile(path.join(output, "asset-workspace-readiness.json"),
        JSON.stringify({ schemaVersion: 1, expectedHead: expected, form, phase, ...readiness }, null, 2) + "\n");
    } catch (diagnosticError) {
      errors.push("Asset workspace diagnostic failed: " + String(diagnosticError));
    }
    throw error;
  }
  check("asset workspace loads in packaged Studio", await verifyButton.isVisible());
  await markPhase("visual-assets-workspace-screenshot");
  await withinQaDeadline("visual-assets-workspace-screenshot", () => page.screenshot({ path: path.join(output, "asset-workspace.png"), timeout: 15000 }), 20000);
  await markPhase("visual-assets-workspace-saved");
  const helper = path.join(resources, "native/x64/photoshoot-wgc.exe"), helperBytes = await fs.readFile(helper);
  const helperReceipt = JSON.parse(await fs.readFile(path.join(resources, "native/x64/build.json"), "utf8"));
  check("packaged helper receipt matches exact bytes", helperBytes.length === helperReceipt.bytes && hash(helperBytes) === helperReceipt.sha256);
  await markPhase("packaged-native-checkpoints");
  const native = await withQaAuthority(endpoint, () => runNativeQa({ origin: endpoint.origin, output: path.join(output, "native"), helper }));
  check("packaged public native checkpoint protocol is exercised", native.checkpointCount >= 3);
  await closeStudio();
  check("Studio exit preserves another client's recording session", (await request(`/api/recordings/${recordingId}`)).id === recordingId);
  const afterClose = await request(`/api/projects/${project.manifest.id}/shots/${project.shots[0].id}/run`, {});
  check("authority captures after Studio and portable launcher exit", afterClose.status === "passed");
  page = await launch();
  check("Studio reopens against the same authority and run history", (await request("/api/snapshot")).recentRuns.some(run => run.id === report.id));
  await request(`/api/recordings/${recordingId}`, undefined, "DELETE"); recordingId = undefined;
  await closeStudio(); await stopAuthority();
  await launch({ PLAYWRIGHT_BROWSERS_PATH: path.join(output, "empty-browser-cache") });
  const missing = await request(`/api/projects/${project.manifest.id}/shots/${project.shots[0].id}/run`, {});
  check("new authority without Chromium reports a clear capture failure", missing.status === "failed" && /executable|install/i.test(missing.error ?? ""));
  await closeStudio(); await stopAuthority();
  check("packaged renderer has no uncaught errors", rendererErrors.length === 0);
} catch (error) { primaryFailure = error; failurePhase = phase; errors.push(String(error)); console.error(error); }
finally {
  try { await markPhase("cleanup-studio"); await closeStudio({ cleanup: true }); }
  catch (error) {
    cleanupFailures.push({ stage: "studio", sameAsPrimary: error === primaryFailure, code: errorCode(error, "STUDIO_CLOSE_FAILED") });
    if (error !== primaryFailure) errors.push("Studio cleanup: " + error);
  }
  if (endpoint && recordingId) try {
    await markPhase("cleanup-recording");
    await request("/api/recordings/" + encodeURIComponent(recordingId), undefined, "DELETE", 15000);
    recordingId = undefined;
  } catch (error) { errors.push("Recording cleanup: " + error); }
  if (endpoint) try { await markPhase("cleanup-authority"); await stopAuthority(); }
  catch (error) { errors.push("Authority cleanup: " + error); }
  if (blocker?.listening) try {
    await withinQaDeadline("blocker-close", () => new Promise(resolve => blocker.close(resolve)), 10000);
  } catch (error) { errors.push("Port-blocker cleanup: " + error); }
  try {
    await markPhase("final-source-identity");
    assert.equal(await git("rev-parse", "HEAD"), expected);
    assert.equal(await git("status", "--porcelain"), "");
  } catch (error) { errors.push("Source identity: " + error); }
  // A PASS requires three naturally exited Studio process trees and both
  // explicit authority shutdown cycles, not a Playwright promise settlement.
  const studioExitsVerified = studioExitProofs.length === 3 && studioExitProofs.every(proof =>
    proof.passed === true && proof.processRole === "studio" && proof.exitCode === 0 && proof.signalCode === null &&
    proof.remainingOwned === 0 && proof.closeInvocations === 1);
  const portableExitsVerified = form !== "portable" || (wrapperExitProofs.length === 3 &&
    wrapperExitProofs.every(proof => proof.passed && proof.exitCode === 0 && proof.signalCode === null && proof.remainingOwned === 0) &&
    studioExitProofs.every(proof => proof.nativeWitness?.ready && proof.nativeWitness.exit?.exitCode === 0 && !proof.nativeWitness.failureCode));
  if (!portableExitsVerified) errors.push("PORTABLE_STUDIO_EXIT_UNVERIFIED: Independent native Studio and wrapper exit evidence required.");
  const cleanupVerified = studioExitsVerified && portableExitsVerified &&
    shutdownProofs.length === 2 && shutdownProofs.every(proof => proof.passed === true);
  if (!cleanupVerified && errors.length === 0) errors.push("Three Studio exit proofs and two authority shutdowns required.");
  // Failed cleanup is recorded, never hidden by forced child termination or lease deletion.
  const result = {
    schemaVersion: 1, kind: "repo-photoshoot.roadmap-package-qa",
    passed: errors.length === 0 && cleanupVerified, expectedHead: expected, form, executable, output,
    checks, errors, cleanupFailures, shutdownProofs, studioExitProofs, wrapperExitProofs, rendererErrors, failurePhase, lastPhase: phase,
    watchdogExpired: false, cleanupVerified
  };
  await fs.writeFile(reportPath, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  reportWritten = true;
  clearTimeout(absoluteWatchdog);
  console.log("Package QA " + (result.passed ? "PASS" : "FAIL") + ": " + reportPath + " (checks=" + checks.length + "; errors=" + errors.length + "; failurePhase=" + (failurePhase ?? "none") + ")");
  // This dedicated QA runner exits itself after an incomplete/failed run.
  // Child app/service PIDs remain untouched for exact owner reconciliation.
  if (errors.length) process.exit(1);
}
