import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { runNativeQa } from "./qa-native-windows.mjs";
import { withQaAuthority, authenticatedQaFetch } from "./qa-authority-transport.mjs";

// The old single-shell source harness is retained for historical evidence. This
// driver qualifies the current authenticated authority without weakening any of
// runNativeQa's WGC, review, checkpoint, privacy, input or cleanup assertions.
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Roadmap native QA requires Windows x64.");
const root = fileURLToPath(new URL("../", import.meta.url)), exec = promisify(execFile);
const at = process.argv.indexOf("--expected-head"), expected = at >= 0 ? process.argv[at + 1] : undefined;
if (!expected || !/^[a-f0-9]{40}$/.test(expected)) throw new Error("--expected-head is required.");
const git = async (...args) => (await exec("git.exe", args, { cwd: root, windowsHide: true, timeout: 30000 })).stdout.trim();
assert.equal(await git("rev-parse", "HEAD"), expected); assert.equal(await git("status", "--porcelain"), "");
const helper = path.join(root, "native/windows/bin/x64/photoshoot-wgc.exe"), standalone = path.join(root, "dist-node/standalone.js");
await fs.access(helper); await fs.access(standalone);
const compiled = await exec(process.execPath, [path.join(root, "scripts/build-native-fixture.mjs")], { cwd: root, windowsHide: true, timeout: 200000, maxBuffer: 8 * 1024 * 1024 });
process.stdout.write(compiled.stdout); process.stderr.write(compiled.stderr);
const output = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-roadmap-native-")), home = path.join(output, "home");
const env = { ...process.env, PHOTOSHOOT_HOME: home, PHOTOSHOOT_RUNS_DIR: path.join(home, "runs"), PHOTOSHOOT_DISABLE_DEMO: "1", PHOTOSHOOT_NATIVE_HELPER: helper, PHOTOSHOOT_STATIC_DIR: path.join(root, "dist") };
for (const key of ["PHOTOSHOOT_API_TOKEN", "PHOTOSHOOT_API_PORT", "PHOTOSHOOT_DEV_URL", "ELECTRON_RUN_AS_NODE"]) delete env[key];
const child = spawn(process.execPath, [standalone, "--port", "0"], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let stdout = "", stderr = "", spawnError, endpoint, native;
const errors = [];
child.once("error", error => { spawnError = error; });
child.stdout.on("data", value => { stdout = (stdout + value).slice(-64000); });
child.stderr.on("data", value => { stderr = (stderr + value).slice(-64000); });
async function waitFor(test, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await test()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error("Timed out: " + label);
}
try {
  await waitFor(async () => {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error("Authority exited before readiness: " + stderr);
    try { endpoint = JSON.parse(await fs.readFile(path.join(home, "authority.json"), "utf8")); return endpoint.pid === child.pid; }
    catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return false; throw error; }
  }, "owned authority descriptor");
  const fetchOwned = authenticatedQaFetch(endpoint);
  const identity = await fetchOwned(endpoint.origin + "/api/platform/identity").then(response => { assert.equal(response.ok, true); return response.json(); });
  assert.equal(identity.instanceId, endpoint.instanceId);
  native = await withQaAuthority(endpoint, () => runNativeQa({ origin: endpoint.origin, output: path.join(output, "native"), helper }));
  assert.ok(native.checkpointCount >= 3, "public native checkpoint proof is present");
} catch (error) { errors.push(String(error)); console.error(error); }
finally {
  if (endpoint && child.exitCode === null && child.signalCode === null) {
    try {
      const response = await authenticatedQaFetch(endpoint)(endpoint.origin + "/api/platform/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instanceId: endpoint.instanceId, confirmed: true }), signal: AbortSignal.timeout(10000) });
      assert.ok(response.ok, "owned authority accepted explicit shutdown");
      await waitFor(async () => child.exitCode !== null || child.signalCode !== null, "owned authority exit");
      assert.equal(child.exitCode, 0);
      await assert.rejects(fs.stat(path.join(home, "authority.json")));
      await assert.rejects(fs.stat(path.join(home, "authority.lock.json")));
    } catch (error) { errors.push("Authority cleanup: " + error); }
  }
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    errors.push("Owned authority required forced cleanup; result cannot pass."); child.kill();
    try { await waitFor(async () => child.exitCode !== null || child.signalCode !== null, "forced cleanup", 5000); } catch (error) { errors.push(String(error)); }
  }
  try { assert.equal(await git("rev-parse", "HEAD"), expected); assert.equal(await git("status", "--porcelain"), ""); } catch (error) { errors.push("Final identity: " + error); }
  const report = { schemaVersion: 1, kind: "repo-photoshoot.roadmap-native-qa", passed: errors.length === 0, head: expected, output, native: native ?? null, errors };
  await fs.writeFile(path.join(output, "service.stdout.log"), stdout); await fs.writeFile(path.join(output, "service.stderr.log"), stderr);
  await fs.writeFile(path.join(output, "roadmap-native-qa.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2)); if (errors.length) process.exitCode = 1;
}
