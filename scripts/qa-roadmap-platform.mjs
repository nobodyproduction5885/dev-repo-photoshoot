import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";

// Repository-owned final batch QA. This file is not executed by authoring it.
// All projects, approvals and server state are disposable synthetic QA inputs.
const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const index = process.argv.indexOf("--expected-head");
const expectedHead = index >= 0 ? process.argv[index + 1] : undefined;
if (!expectedHead || !/^[a-f0-9]{40}$/.test(expectedHead)) throw new Error("--expected-head <exact-40-character-SHA> is required.");
const git = async (...args) => (await exec("git", args, { cwd: root, windowsHide: true, timeout: 30000 })).stdout.trim();
assert.equal(await git("rev-parse", "HEAD"), expectedHead, "exact source HEAD");
assert.equal(await git("status", "--porcelain"), "", "clean source worktree");
const branch = await git("branch", "--show-current"); assert.ok(branch, "not detached");
for (const filename of ["standalone.js", "authority.js", "playwright.js", "cli.js", "mcp.js"]) await fs.access(path.join(root, "dist-node", filename));

const output = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-roadmap-qa-"));
const home = path.join(output, "authority"), projectRoot = path.join(output, "test-repository");
const checks = [], errors = [], owned = [];
let browser, service, endpoint, mcp, checkpointSession, client;
let serviceOut = "", serviceErr = "", fixtureChanged = false;
const originalHome = process.env.PHOTOSHOOT_HOME;
const originalRuns = process.env.PHOTOSHOOT_RUNS_DIR;
const env = { ...process.env, PHOTOSHOOT_HOME: home, PHOTOSHOOT_RUNS_DIR: path.join(home, "runs"), PHOTOSHOOT_DISABLE_DEMO: "1", PHOTOSHOOT_STATIC_DIR: path.join(root, "dist") };
for (const key of ["PHOTOSHOOT_API_TOKEN", "PHOTOSHOOT_API_PORT", "PHOTOSHOOT_DEV_URL", "PHOTOSHOOT_NATIVE_HELPER", "ELECTRON_RUN_AS_NODE"]) delete env[key];
process.env.PHOTOSHOOT_HOME = home; process.env.PHOTOSHOOT_RUNS_DIR = env.PHOTOSHOOT_RUNS_DIR;
function check(name, condition = true) { assert.ok(condition, name); checks.push({ name, passed: true }); console.log("PASS " + name); }
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(predicate, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await predicate()) return; await delay(100); }
  throw new Error("Timed out: " + label);
}
function launch(script, args = []) {
  const child = spawn(process.execPath, [path.join(root, "dist-node", script), ...args], { cwd: root, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  owned.push(child); return child;
}
function startMcp() {
  const child = launch("mcp.js"), pending = new Map(); let serial = 0, stderr = "";
  child.stderr.on("data", data => { stderr = (stderr + data).slice(-32000); });
  const lines = readline.createInterface({ input: child.stdout });
  const rejectAll = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  lines.on("line", line => {
    try {
      const response = JSON.parse(line), item = pending.get(response.id); if (!item) return;
      clearTimeout(item.timer); pending.delete(response.id);
      if (response.error) item.reject(new Error(JSON.stringify(response.error))); else item.resolve(response.result);
    } catch (error) { rejectAll(error); }
  });
  child.once("error", rejectAll);
  child.once("exit", () => rejectAll(new Error("MCP exited: " + stderr)));
  return {
    async request(method, params = {}) {
      const id = ++serial;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("MCP request timed out: " + method)); }, 15000);
        pending.set(id, { timer, resolve, reject }); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    },
    async close() { child.stdin.end(); await waitUntil(async () => child.exitCode !== null || child.signalCode !== null, "MCP client exit", 10000); lines.close(); }
  };
}
const fixture = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html><html><head><style>body{margin:0;background:#fff;color:#111;font:20px Arial}main{padding:20px}#state{width:100px;height:80px;background:${fixtureChanged ? "#00a050" : "#0050a0"}}</style></head><body><main><h1>Invoice fixture</h1><div id="state"></div><button id="save" onclick="document.getElementById('state').style.background='#b00000'">Save</button></main></body></html>`);
});

try {
  await new Promise((resolve, reject) => { fixture.once("error", reject); fixture.listen(0, "127.0.0.1", resolve); });
  const targetOrigin = "http://127.0.0.1:" + fixture.address().port;
  const write = async (relative, value) => { const filename = path.join(projectRoot, relative); await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, JSON.stringify(value, null, 2) + "\n"); };
  await write(".photoshoot/project.json", { version: 1, id: "roadmap-fixture", name: "Roadmap QA", repositoryRoot: ".", target: { kind: "web", url: targetOrigin, reuseExisting: true }, defaults: { locale: "en-US", timezoneId: "UTC", colorScheme: "light" } });
  await write(".photoshoot/scenes/invoice.json", { version: 1, id: "invoice", name: "Invoice", path: "/", steps: [], locale: "en-US", timezoneId: "UTC", colorScheme: "light", reducedMotion: true });
  await write(".photoshoot/shots/invoice.json", { version: 1, id: "invoice", name: "Invoice", sceneId: "invoice", viewport: { width: 800, height: 600, deviceScaleFactor: 1 }, frame: { kind: "viewport" }, composition: { width: 900, height: 700, background: "#ffffff", padding: 10, radius: 0, shadow: false, browserFrame: false }, validation: { requiredSelectors: ["#save"], failOnConsoleError: true, stableForMs: 200 }, output: { filename: "invoice.png", approvedDirectory: "docs/assets" } });
  await write(".photoshoot/packs/docs.json", { version: 1, id: "docs", name: "Docs", shotIds: ["invoice"] });

  service = launch("standalone.js", ["--port", "0"]);
  let serviceSpawnError;
  service.once("error", error => { serviceSpawnError = error; });
  service.stdout.on("data", data => { serviceOut = (serviceOut + data).slice(-64000); });
  service.stderr.on("data", data => { serviceErr = (serviceErr + data).slice(-64000); });
  await waitUntil(async () => {
    if (serviceSpawnError) throw serviceSpawnError;
    if (service.exitCode !== null) throw new Error("Authority exited before ready: " + serviceErr);
    try { endpoint = JSON.parse(await fs.readFile(path.join(home, "authority.json"), "utf8")); return endpoint.pid === service.pid; }
    catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return false; throw error; }
  }, "authority descriptor");
  client = await import(pathToFileURL(path.join(root, "dist-node/authority.js")).href);
  const connected = await client.connectAuthority();
  check("exact isolated authority instance", connected.instanceId === endpoint.instanceId && connected.pid === service.pid);
  const op = (name, input = {}) => client.call(name, input, endpoint);
  const caps = await op("capabilities");
  for (const name of ["checkpoints.capture", "checkpoints.web.capture", "assets.promote", "authoring.preview", "recording.start"]) check("capability advertises " + name, caps.operations.some(item => item.name === name));
  const cli = await exec(process.execPath, [path.join(root, "dist-node/cli.js"), "service", "status"], { cwd: root, env, timeout: 15000, windowsHide: true });
  const status = JSON.parse(cli.stdout);
  check("CLI connects to existing authority without printing its token", status.instanceId === endpoint.instanceId && status.pid === endpoint.pid && !Object.hasOwn(status, "token"));
  mcp = startMcp();
  await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "roadmap-qa", version: "1" } });
  const toolList = await mcp.request("tools/list");
  check("MCP shares native/web/asset operation catalogue", ["photoshoot_checkpoints_capture", "photoshoot_checkpoints_web_capture", "photoshoot_assets_promote"].every(name => toolList.tools.some(tool => tool.name === name)));
  await op("projects.register", { root: projectRoot });
  const listed = await mcp.request("tools/call", { name: "photoshoot_list_projects", arguments: {} });
  check("MCP sees project registered through the same HTTP authority", JSON.parse(listed.content[0].text).some(project => project.id === "roadmap-fixture"));
  await mcp.close(); mcp = undefined;
  check("authority survives MCP client exit", (await client.connectAuthority()).instanceId === endpoint.instanceId);

  const first = await op("assets.refresh", { projectId: "roadmap-fixture", packId: "docs" });
  check("first refresh is an unapproved changed capture set", first.exitCode === 1 && first.runIds.length === 1);
  const approvedPath = path.join(projectRoot, "docs/assets/invoice.png");
  await assert.rejects(fs.stat(approvedPath)); check("refresh did not write an approved repository image");
  const review = await op("assets.review", { setId: first.id });
  await assert.rejects(op("assets.promote", { setId: first.id, fingerprint: "0".repeat(64), approvalConfirmed: true }));
  check("stale approval fingerprint refused");
  // Explicit fixture-only baseline establishment; never a real consumer approval.
  await op("assets.promote", { setId: first.id, fingerprint: review.fingerprint, approvalConfirmed: true });
  const baselineHash = sha(await fs.readFile(approvedPath));
  check("explicit synthetic approval records current provenance", (await op("assets.freshness", { projectId: "roadmap-fixture", packId: "docs" }))[0].status === "current");
  const same = await op("assets.verify", { projectId: "roadmap-fixture", packId: "docs" });
  check("unchanged docs verification returns zero", same.exitCode === 0 && same.status === "passed");
  fixtureChanged = true;
  const changed = await op("assets.verify", { projectId: "roadmap-fixture", packId: "docs" });
  check("changed docs verification returns one without approval", changed.exitCode === 1 && sha(await fs.readFile(approvedPath)) === baselineHash);
  fixtureChanged = false;

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "light", reducedMotion: "reduce" });
  await page.goto(targetOrigin); await page.locator("#save").waitFor();
  const { createPlaywrightCheckpointSession } = await import(pathToFileURL(path.join(root, "dist-node/playwright.js")).href);
  checkpointSession = await createPlaywrightCheckpointSession(page, { projectId: "roadmap-fixture", sessionId: "web-" + randomUUID(), privacyAcknowledged: true });
  const before = await checkpointSession.capture("before-save", "invoice");
  check("test-owned page repeats the same baseline", before.outcome === "same" && before.sequence === 1);
  await page.locator("#save").click(); // external test is the only state driver
  const after = await checkpointSession.capture("after-save", "invoice");
  check("test-owned changed checkpoint is distinct and never approved", after.outcome === "changed" && after.sequence === 2 && sha(await fs.readFile(approvedPath)) === baselineHash);
  await checkpointSession.close(); checkpointSession = undefined;
  check("checkpoint close leaves test-owned page open", !page.isClosed());
  await browser.close(); browser = undefined;

  const profiles = await op("profiles.list");
  check("versioned presentation profiles available", profiles.some(profile => profile.id === "docs-standard@1"));
  const draft = await op("authoring.preview", { projectId: "roadmap-fixture", profileId: "docs-standard@1", shotIds: ["invoice"] });
  check("presentation preview is nonmutating", (await op("assets.freshness", { projectId: "roadmap-fixture", packId: "docs" }))[0].status === "current");
  await op("authoring.apply", { reviewId: draft.reviewId, fingerprint: draft.fingerprint, confirmed: true });
  check("reviewed profile edit makes old image visibly stale", (await op("assets.freshness", { projectId: "roadmap-fixture", packId: "docs" }))[0].status === "stale-recipe");
  await assert.rejects(op("assets.review", { setId: first.id })); check("old capture set cannot promote against changed recipes");
  check("recipe edit preserves approved image bytes", sha(await fs.readFile(approvedPath)) === baselineHash);
} catch (error) { errors.push(String(error)); console.error(error); }
finally {
  if (checkpointSession) try { await checkpointSession.close(); } catch (error) { errors.push("Checkpoint cleanup: " + error); }
  if (browser) try { await browser.close(); } catch (error) { errors.push("Browser cleanup: " + error); }
  if (mcp) try { await mcp.close(); } catch (error) { errors.push("MCP cleanup: " + error); }
  if (service && service.exitCode === null && service.signalCode === null && endpoint && client) {
    try {
      await client.requestAuthority(endpoint, "/api/platform/stop", { instanceId: endpoint.instanceId, confirmed: true }, 10000);
      await waitUntil(async () => service.exitCode !== null || service.signalCode !== null, "explicit authority shutdown", 30000);
      assert.equal(service.exitCode, 0);
      await assert.rejects(fs.stat(path.join(home, "authority.json")));
      await assert.rejects(fs.stat(path.join(home, "authority.lock.json")));
      check("explicit authority stop removes descriptor and lease");
    } catch (error) { errors.push("Authority cleanup: " + error); }
  }
  for (const child of owned) if (child.pid && child.exitCode === null && child.signalCode === null) {
    errors.push("Owned child required forced cleanup; this run cannot pass. PID " + child.pid);
    child.kill();
    try { await waitUntil(async () => child.exitCode !== null || child.signalCode !== null, "forced owned child exit", 5000); } catch (error) { errors.push(String(error)); }
  }
  fixture.closeAllConnections();
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  if (originalHome === undefined) delete process.env.PHOTOSHOOT_HOME; else process.env.PHOTOSHOOT_HOME = originalHome;
  if (originalRuns === undefined) delete process.env.PHOTOSHOOT_RUNS_DIR; else process.env.PHOTOSHOOT_RUNS_DIR = originalRuns;
  try { assert.equal(await git("rev-parse", "HEAD"), expectedHead); assert.equal(await git("status", "--porcelain"), ""); check("source HEAD and worktree remain unchanged"); } catch (error) { errors.push("Final identity: " + error); }
  const report = { schemaVersion: 1, kind: "repo-photoshoot.roadmap-platform-qa", passed: errors.length === 0, head: expectedHead, branch, output, checks, errors,
    limitations: ["This is synthetic source/platform/browser evidence, not Windows installed-client, native-consumer, packaging, or release acceptance."] };
  await fs.writeFile(path.join(output, "service.stdout.log"), serviceOut); await fs.writeFile(path.join(output, "service.stderr.log"), serviceErr);
  await fs.writeFile(path.join(output, "roadmap-platform-qa.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2)); if (errors.length) process.exitCode = 1;
}
