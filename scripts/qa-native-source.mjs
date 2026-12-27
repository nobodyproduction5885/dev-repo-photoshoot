import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { runNativeQa } from "./qa-native-windows.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Source native QA requires Windows x64.");
}

function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error("Missing value for " + name + ".");
  }
  return value;
}

function combineError(current, next, label) {
  const detail = next instanceof Error ? next.message : String(next);
  if (!current) return new Error(label + ": " + detail);
  const prior = current instanceof Error ? current.message : String(current);
  return new Error(prior + "; " + label + ": " + detail);
}

async function command(file, args, label) {
  const started = Date.now();
  try {
    const result = await exec(file, args, {
      cwd: root,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    console.log("PASS " + label + " (" + (Date.now() - started) + "ms)");
    return result;
  } catch (error) {
    if (error && error.stdout) process.stdout.write(String(error.stdout));
    if (error && error.stderr) process.stderr.write(String(error.stderr));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(label + " failed: " + detail);
  }
}

async function npmRun(scriptName) {
  const comspec = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
  return command(comspec, ["/d", "/s", "/c", "npm run " + scriptName], "npm run " + scriptName);
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a loopback port.")));
        return;
      }
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitForHealth(origin, child, stdout, stderr, spawnFailure) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const failure = spawnFailure();
    if (failure) {
      throw new Error("Source service failed to start: " + failure.message);
    }
    if (child.exitCode !== null) {
      throw new Error(
        "Source service exited early with code " + child.exitCode +
        ".\nSTDOUT:\n" + stdout() + "\nSTDERR:\n" + stderr()
      );
    }
    try {
      const response = await fetch(origin + "/api/health", {
        signal: AbortSignal.timeout(1_000)
      });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(
    "Source service did not become ready at " + origin +
    ".\nSTDOUT:\n" + stdout() + "\nSTDERR:\n" + stderr()
  );
}

async function stopOwned(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve, reject) => {
    child.once("close", resolve);
    child.once("error", reject);
  });
  if (!child.kill()) {
    throw new Error("Source service termination request was not accepted.");
  }
  await Promise.race([
    exited,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Source service cleanup timed out.")),
        10_000
      );
      timer.unref();
    })
  ]);
}

const expectedBranch = argument("--expected-branch");
const expectedHead = argument("--expected-head");
if (expectedBranch !== undefined && !/^[A-Za-z0-9._/-]+$/.test(expectedBranch)) {
  throw new Error("Expected branch argument is malformed.");
}
if (expectedHead !== undefined && !/^[0-9a-f]{40}$/i.test(expectedHead)) {
  throw new Error("Expected HEAD argument is malformed.");
}

const statusBefore = await command("git", ["status", "--porcelain"], "clean-worktree preflight");
if (statusBefore.stdout.trim()) {
  throw new Error("Worktree is not clean. Stop before native QA.");
}
const branch = (await command("git", ["branch", "--show-current"], "branch identity")).stdout.trim();
if (!branch) {
  throw new Error("Detached HEAD is not accepted for source native QA.");
}
const head = (await command("git", ["rev-parse", "HEAD"], "source HEAD identity")).stdout.trim();
if (expectedBranch && branch !== expectedBranch) {
  throw new Error("Unexpected branch: " + branch + "; expected " + expectedBranch + ".");
}
if (expectedHead && head.toLowerCase() !== expectedHead.toLowerCase()) {
  throw new Error("Unexpected HEAD: " + head + "; expected " + expectedHead + ".");
}
await command("git", ["diff", "--check"], "Git whitespace check");

await command(process.execPath, ["scripts/build-native.mjs", "--fixture"], "native helper + fixture build");
await npmRun("build:node");

const helper = path.join(root, "native", "windows", "bin", "x64", "photoshoot-wgc.exe");
const fixture = path.join(root, "native", "windows", "bin", "x64", "photoshoot-native-fixture.exe");
const helperReceiptPath = path.join(root, "native", "windows", "bin", "x64", "build.json");
const standalone = path.join(root, "dist-node", "standalone.js");
for (const required of [helper, fixture, helperReceiptPath, standalone]) {
  const stat = await fs.stat(required).catch(() => undefined);
  if (!stat || !stat.isFile()) {
    throw new Error("Required QA artifact is missing: " + required);
  }
}

const helperBytes = await fs.readFile(helper);
const helperReceipt = JSON.parse(await fs.readFile(helperReceiptPath, "utf8"));
const helperSha256 = createHash("sha256").update(helperBytes).digest("hex");
if (
  helperReceipt.protocol !== 1 ||
  helperReceipt.architecture !== "x64" ||
  helperReceipt.bytes !== helperBytes.length ||
  String(helperReceipt.sha256).toLowerCase() !== helperSha256
) {
  throw new Error("Native helper build receipt does not match the exact helper bytes.");
}
console.log("PASS native helper receipt " + helperSha256);

const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
const output = path.join(root, ".validation", "native-source-" + timestamp);
const home = path.join(output, "home");
await fs.mkdir(home, { recursive: true });

const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  PHOTOSHOOT_HOME: home,
  PHOTOSHOOT_DISABLE_DEMO: "1",
  PHOTOSHOOT_NATIVE_HELPER: helper
};
for (const key of [
  "PHOTOSHOOT_API_TOKEN",
  "PHOTOSHOOT_API_PORT",
  "PHOTOSHOOT_STATIC_DIR",
  "PHOTOSHOOT_DEV_URL"
]) {
  delete env[key];
}

let serverOut = "";
let serverErr = "";
const retain = (value, chunk) => (value + String(chunk)).slice(-128 * 1024);
const server = spawn(process.execPath, [standalone, "--port", String(port)], {
  cwd: root,
  env,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"]
});
let serverSpawnError;
server.once("error", error => { serverSpawnError = error; });
server.stdout.on("data", chunk => { serverOut = retain(serverOut, chunk); });
server.stderr.on("data", chunk => { serverErr = retain(serverErr, chunk); });

let primaryError;
let result;
try {
  await waitForHealth(origin, server, () => serverOut, () => serverErr, () => serverSpawnError);
  console.log("PASS isolated source service ready at " + origin);
  result = await runNativeQa({ origin, output, helper });
} catch (error) {
  primaryError = combineError(primaryError, error, "native QA");
} finally {
  try {
    await stopOwned(server);
  } catch (error) {
    primaryError = combineError(primaryError, error, "source service cleanup");
  }
  try {
    await fs.mkdir(output, { recursive: true });
    await Promise.all([
      fs.writeFile(path.join(output, "server.stdout.log"), serverOut, "utf8"),
      fs.writeFile(path.join(output, "server.stderr.log"), serverErr, "utf8")
    ]);
  } catch (error) {
    primaryError = combineError(primaryError, error, "server evidence write");
  }
}

let finalHead;
let finalWorktreeClean = false;
try {
  finalHead = (await command("git", ["rev-parse", "HEAD"], "final source HEAD identity")).stdout.trim();
  if (finalHead !== head) {
    throw new Error("HEAD changed during native QA: " + head + " -> " + finalHead);
  }
  const finalStatus = await command("git", ["status", "--porcelain"], "final clean-worktree check");
  finalWorktreeClean = !finalStatus.stdout.trim();
  if (!finalWorktreeClean) {
    throw new Error("Native QA mutated the tracked worktree.");
  }
} catch (error) {
  primaryError = combineError(primaryError, error, "final repository identity");
}

const summary = {
  schemaVersion: 1,
  kind: "repo-photoshoot.source-native-qa",
  passed: !primaryError,
  branch,
  head,
  expectedBranch: expectedBranch ?? null,
  expectedHead: expectedHead ?? null,
  finalHead: finalHead ?? null,
  finalWorktreeClean,
  platform: process.platform,
  architecture: process.arch,
  node: process.version,
  helper: {
    bytes: helperBytes.length,
    sha256: helperSha256,
    receipt: helperReceipt
  },
  origin,
  output,
  result: result ?? null,
  error: primaryError ? String(primaryError) : null
};

try {
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(
    path.join(output, "source-native-qa.json"),
    JSON.stringify(summary, null, 2) + "\n",
    "utf8"
  );
} catch (error) {
  primaryError = combineError(primaryError, error, "summary evidence write");
  summary.passed = false;
  summary.error = String(primaryError);
}
console.log(JSON.stringify(summary, null, 2));

if (primaryError) throw primaryError;
