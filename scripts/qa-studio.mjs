import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { chromium } from "playwright";

const root = path.resolve(process.cwd());
const apiToken = process.env.PHOTOSHOOT_API_TOKEN || randomUUID();
const validationDirectory = path.join(root, ".validation");
const reportPath = path.join(validationDirectory, "studio-qa.json");
const screenshotPath = path.join(validationDirectory, "studio-overview.png");
const rawEditorPath = path.join(validationDirectory, "studio-raw-editor.png");
const pointStudioPath = path.join(validationDirectory, "point-studio.png");
const onboardingPath = path.join(validationDirectory, "guided-onboarding.png");
const disposableRoot = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-studio-qa-"));
const runtimeHome = path.join(disposableRoot, "runtime");
const projectA = path.join(disposableRoot, "project-a");
const projectB = path.join(disposableRoot, "project-b");
const demoTarget = path.join(disposableRoot, "demo-target.mjs");
const onboardingSuccess = path.join(disposableRoot, "onboarding-success");
const onboardingFailure = path.join(disposableRoot, "onboarding-failure");
const onboardingConflict = path.join(disposableRoot, "onboarding-conflict");

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("No free port"));
      server.close(() => resolve(address.port));
    });
  });
}

async function waitFor(url, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function requestJson(url, init) {
  const response = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", "x-photoshoot-token": apiToken, ...(init?.headers ?? {}) }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error || `Request failed: ${response.status}`);
  return body;
}

async function prepareProject(destination, id, name, sharedScene = false) {
  await fs.cp(path.join(root, "examples", "demo-repo"), destination, { recursive: true });
  const manifestFile = path.join(destination, ".photoshoot", "project.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  manifest.id = id;
  manifest.name = name;
  manifest.target.startCommand = `\${PHOTOSHOOT_NODE} "${demoTarget}" --port \${PHOTOSHOOT_PORT}`;
  await fs.writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

  if (sharedScene) {
    const sharedShotFile = path.join(destination, ".photoshoot", "shots", "variance-report.json");
    const sharedShot = JSON.parse(await fs.readFile(sharedShotFile, "utf8"));
    sharedShot.sceneId = "dashboard-quarter";
    await fs.writeFile(sharedShotFile, `${JSON.stringify(sharedShot, null, 2)}\n`);
  }
}

const targetSource = await fs.readFile(path.join(root, "scripts", "demo-target.mjs"), "utf8");
const targetNeedle = "    document.body.dataset.state='ready';\n  </script>";
if (!targetSource.includes(targetNeedle)) throw new Error("Could not install the disposable click-position probe.");
await fs.writeFile(demoTarget, targetSource.replace(targetNeedle, `    document.body.dataset.state='ready';
    document.addEventListener('click', (event) => {
      const x = event.clientX / window.innerWidth;
      const y = event.clientY / window.innerHeight;
      if (Math.abs(x - 0.46) <= 0.025 && Math.abs(y - 0.41) <= 0.025) document.body.dataset.pointOne = 'ready';
      if (Math.abs(x - 0.65) <= 0.025 && Math.abs(y - 0.70) <= 0.025) document.body.dataset.pointTwo = 'ready';
    }, true);
  </script>`));

await prepareProject(projectA, "studio-qa-a", "Studio QA A", true);
await prepareProject(projectB, "studio-qa-b", "Studio QA B");

const successServer = `
  import http from "node:http";
  const value = (name) => process.argv[process.argv.indexOf(name) + 1];
  const host = value("--host") || "127.0.0.1";
  const port = Number(value("--port"));
  const server = http.createServer((request, response) => {
    response.writeHead(request.url === "/health" ? 200 : 404);
    response.end(process.env.QA_MODE || "ok");
  });
  server.listen(port, host, () => console.log("guided target ready"));
`;
for (const destination of [onboardingSuccess, onboardingConflict]) {
  await fs.mkdir(path.join(destination, "app"), { recursive: true });
  await fs.writeFile(path.join(destination, "package.json"), JSON.stringify({
    name: path.basename(destination),
    scripts: { dev: "vite", serve: "node server.mjs" },
    devDependencies: { vite: "7" }
  }), "utf8");
  await fs.writeFile(path.join(destination, "README.md"), "Open http://127.0.0.1:8000/#/read/qa after npm run serve.\n", "utf8");
  await fs.writeFile(path.join(destination, "server.mjs"), successServer, "utf8");
  await fs.writeFile(path.join(destination, "app", "server.mjs"), successServer, "utf8");
}
await fs.mkdir(path.join(onboardingConflict, ".photoshoot"), { recursive: true });
await fs.writeFile(path.join(onboardingConflict, ".photoshoot", "notes.txt"), "existing manual configuration", "utf8");
await fs.mkdir(onboardingFailure, { recursive: true });
await fs.writeFile(path.join(onboardingFailure, "package.json"), JSON.stringify({
  name: "onboarding-failure",
  scripts: { serve: "node fail.mjs" }
}), "utf8");
await fs.writeFile(path.join(onboardingFailure, "fail.mjs"), "console.error('guided launch failure diagnostic'); process.exit(9);\n", "utf8");

const sceneFile = path.join(projectA, ".photoshoot", "scenes", "dashboard-quarter.json");
const seededScene = JSON.parse(await fs.readFile(sceneFile, "utf8"));
seededScene.steps = [
  seededScene.steps[0],
  { action: "waitFor", selector: "body[data-point-one='ready']", state: "visible", timeoutMs: 5000 },
  ...seededScene.steps.slice(1),
  { action: "waitFor", selector: "body[data-point-two='ready']", state: "visible", timeoutMs: 5000 }
];
await fs.writeFile(sceneFile, `${JSON.stringify(seededScene, null, 2)}\n`);
const originalNonPointSteps = seededScene.steps;

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["dist-node/standalone.js", "--port", String(port), "--static", "dist"], {
  cwd: root,
  env: {
    ...process.env,
    PHOTOSHOOT_HOME: runtimeHome,
    PHOTOSHOOT_API_TOKEN: apiToken,
    PHOTOSHOOT_DISABLE_DEMO: "1",
    PHOTOSHOOT_API_PORT: String(port)
  },
  stdio: ["ignore", "pipe", "pipe"]
});

const serverLogs = [];
server.stdout.on("data", (chunk) => serverLogs.push(chunk.toString()));
server.stderr.on("data", (chunk) => serverLogs.push(chunk.toString()));

let browser;
let page;
let vite;
let studioOrigin = origin;
const checks = [];
const consoleErrors = [];
const expectedConsoleErrors = [];
let expectHttpFailure = false;
let report;
try {
  await fs.mkdir(validationDirectory, { recursive: true });
  await waitFor(`${origin}/api/health`);
  await requestJson(`${origin}/api/projects/register`, { method: "POST", body: JSON.stringify({ root: projectA }) });
  await requestJson(`${origin}/api/projects/register`, { method: "POST", body: JSON.stringify({ root: projectB }) });
  const rawTake = await requestJson(`${origin}/api/projects/studio-qa-a/shots/dashboard-hero/run`, {
    method: "POST",
    body: "{}"
  });
  if (rawTake.status !== "failed") throw new Error("The seeded probe scene should fail before its points are authored.");
  checks.push({ name: "raw-take-produced", passed: Boolean(rawTake.artifactUrls?.raw) });
  for (const [kind, url] of Object.entries(rawTake.artifactUrls)) {
    if (!url) continue;
    const denied = await fetch(`${origin}${url}`);
    const allowed = await fetch(`${origin}${url}`, { headers: { "x-photoshoot-token": apiToken } });
    checks.push({ name: `authenticated-${kind}-artifact`, passed: denied.status === 401 && allowed.status === 200 });
  }


  if (process.env.PHOTOSHOOT_QA_VITE === "1") {
    const { createServer } = await import("vite");
    vite = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false, proxy: { "/api": origin, "/artifacts": origin } } });
    await vite.listen();
    studioOrigin = vite.resolvedUrls.local[0].replace(/\/$/, "");
  }
  browser = await chromium.launch({ headless: true, args: ["--no-proxy-server"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 1 });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (expectHttpFailure && /Failed to load resource.*400/i.test(message.text())) expectedConsoleErrors.push(message.text());
    else consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await page.addInitScript(value => {
    localStorage.setItem("photoshoot.apiToken", value);
    window.__qaRevokedUrls = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { window.__qaRevokedUrls.push(url); revoke(url); };
  }, apiToken);
  await page.goto(studioOrigin, { waitUntil: "networkidle" });
  await page.locator(".app-shell").waitFor();
  checks.push({ name: "studio-shell", passed: await page.locator(".studio-layout").isVisible() });

  await page.getByRole("button", { name: "Dashboard hero" }).click();
  await page.getByRole("button", { name: "Composed" }).click();
  await page.locator(".stage img").waitFor();
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await page.waitForFunction(() => { const image = document.querySelector(".stage img"); return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.src.startsWith("blob:"); });
  const previousImage = await page.locator(".stage img").getAttribute("src");
  checks.push({ name: "dashboard-composed-preview", passed: await page.locator(".stage img").isVisible() });

  await page.getByRole("button", { name: "Raw" }).click();
  await page.locator(".frame-overlay").waitFor();
  await page.screenshot({ path: rawEditorPath, fullPage: true });
  await page.waitForFunction(oldUrl => { const image = document.querySelector(".stage img"); return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.src !== oldUrl; }, previousImage);
  const revoked = await page.evaluate(url => window.__qaRevokedUrls.includes(url), previousImage);
  checks.push({ name: "artifact-object-url-revoked-on-source-change", passed: revoked });
  checks.push({ name: "raw-frame-editor", passed: await page.locator(".frame-overlay").isVisible() });

  await page.getByRole("button", { name: "Point Studio" }).click();
  const pointStudio = page.locator("#point-studio-panel");
  await pointStudio.waitFor();
  await page.waitForTimeout(50);
  const focusedLabel = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  checks.push({ name: "modal-initial-focus", passed: focusedLabel === "Close Point Studio", detail: focusedLabel });
  await pointStudio.locator("select").nth(0).selectOption("studio-qa-a");
  await pointStudio.locator("select").nth(1).selectOption("dashboard-hero");
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".point-studio img")).some(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0));
  checks.push({
    name: "shared-scene-warning",
    passed: await pointStudio.getByText("This scene is shared by 2 shots.", { exact: false }).isVisible()
  });
  checks.push({
    name: "framing-separated-from-points",
    passed: await pointStudio.locator(".frame-overlay").count() === 0
  });

  const pointCanvas = pointStudio.locator(".point-studio__canvas");
  await pointCanvas.locator("img").waitFor();
  const clickCanvas = async (x, y) => {
    const currentCanvasBox = await pointCanvas.boundingBox();
    if (!currentCanvasBox) throw new Error("Point Studio canvas has no bounding box.");
    await page.mouse.click(
      currentCanvasBox.x + currentCanvasBox.width * x,
      currentCanvasBox.y + currentCanvasBox.height * y
    );
  };
  const sequenceRows = pointStudio.locator(".point-studio__steps > button");

  await sequenceRows.nth(0).click();
  await pointStudio.getByRole("button", { name: "Add point" }).click();
  await clickCanvas(0.45, 0.40);
  const labelInput = pointStudio.getByRole("textbox", { name: "Label", exact: true });
  await labelInput.press("Control+A");
  await labelInput.pressSequentially("First action label");

  const sequenceText = await sequenceRows.allTextContents();
  const bodyReadyIndex = sequenceText.findIndex((value) => value.includes("body[data-state='ready']"));
  if (bodyReadyIndex < 0) throw new Error("Could not locate the global body-ready scene step.");
  await sequenceRows.nth(bodyReadyIndex).click();
  await pointStudio.getByRole("button", { name: "Add point" }).click();
  await clickCanvas(0.65, 0.70);
  await labelInput.press("Control+A");
  await labelInput.pressSequentially("Second action label");

  await pointStudio.getByRole("button", { name: "Add point" }).click();
  await clickCanvas(0.20, 0.20);
  await labelInput.press("Control+A");
  await labelInput.pressSequentially("Delete me");
  await pointStudio.getByRole("button", { name: "Earlier" }).click();
  await pointStudio.getByRole("button", { name: "Delete selected point" }).click();

  const markers = pointStudio.locator(".point-studio__marker");
  const firstMarkerBox = await markers.nth(0).boundingBox();
  if (!firstMarkerBox) throw new Error("The first Point Studio marker is not visible.");
  const dragCanvasBox = await pointCanvas.boundingBox();
  if (!dragCanvasBox) throw new Error("Point Studio canvas has no bounding box for dragging.");
  await page.mouse.move(firstMarkerBox.x + firstMarkerBox.width / 2, firstMarkerBox.y + firstMarkerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    dragCanvasBox.x + dragCanvasBox.width * 0.46,
    dragCanvasBox.y + dragCanvasBox.height * 0.41,
    { steps: 5 }
  );
  await page.mouse.up();

  await markers.nth(1).click();
  await pointStudio.getByLabel("X").fill("0.65");
  await pointStudio.getByLabel("Y").fill("0.7");
  checks.push({
    name: "visual-point-authoring",
    passed: await markers.count() === 2 && await pointStudio.getByText("Unsaved scene changes").isVisible()
  });

  await pointStudio.getByRole("button", { name: "Save", exact: true }).click();
  await pointStudio.getByText("Scene recipe saved").waitFor();
  const savedScene = JSON.parse(await fs.readFile(sceneFile, "utf8"));
  const savedPoints = savedScene.steps.filter((step) => step.action === "clickPoint");
  const savedNonPoints = savedScene.steps.filter((step) => step.action !== "clickPoint");
  checks.push({
    name: "save-preserves-non-point-steps",
    passed: JSON.stringify(savedNonPoints) === JSON.stringify(originalNonPointSteps)
  });
  checks.push({
    name: "saved-point-values",
    passed: savedPoints.length === 2
      && savedPoints[0].label === "First action label"
      && Math.abs(savedPoints[0].x - 0.46) <= 0.002
      && Math.abs(savedPoints[0].y - 0.41) <= 0.002
      && savedPoints[1].label === "Second action label"
      && savedPoints[1].x === 0.65
      && savedPoints[1].y === 0.7,
    detail: savedPoints
  });

  await pointStudio.getByRole("button", { name: "Refresh projects and takes" }).click();
  await pointStudio.getByText("Scene recipe saved").waitFor();
  const reloadedRows = await sequenceRows.allTextContents();
  checks.push({
    name: "save-reload-global-order",
    passed: reloadedRows.filter((value) => value.includes("clickPoint")).length === 2
      && reloadedRows.findIndex((value) => value.includes("First action label")) < reloadedRows.findIndex((value) => value.includes("Second action label"))
  });

  await pointStudio.getByRole("button", { name: "Run shot" }).click();
  await pointStudio.getByText("Capture completed.", { exact: false }).waitFor({ timeout: 60000 });
  const replayRuns = await requestJson(`${origin}/api/runs?limit=10`);
  const replay = replayRuns.find((candidate) => candidate.projectId === "studio-qa-a" && candidate.shotId === "dashboard-hero");
  checks.push({
    name: "save-reload-replay-click-positions",
    passed: replay?.status === "passed" && replay?.validation?.passed === true,
    detail: replay ? { id: replay.id, status: replay.status, error: replay.error } : undefined
  });

  if (replay?.status !== "passed") throw new Error("A successful replay is required before baseline approval.");
  await requestJson(`${origin}/api/runs/${replay.id}/approve`, { method: "POST", body: JSON.stringify({ approvalConfirmed: true }) });
  const reproduced = await requestJson(`${origin}/api/projects/studio-qa-a/shots/dashboard-hero/run`, { method: "POST", body: "{}" });
  checks.push({ name: "approved-baseline-zero-difference", passed: reproduced.comparison.baselineExists === true && reproduced.comparison.changedRatio === 0 });

  await markers.nth(1).click();
  await pointStudio.getByRole("button", { name: "Add point" }).click();
  await clickCanvas(0.12, 0.12);
  const unsavedCount = await markers.count();
  page.once("dialog", (dialog) => dialog.accept());
  await pointStudio.getByRole("button", { name: "Close Point Studio" }).click();
  await pointStudio.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Point Studio" }).click();
  await pointStudio.waitFor();
  checks.push({ name: "confirmed-discard-restores-saved-state", passed: unsavedCount === 3 && await markers.count() === 2 });

  await pointStudio.locator("select").nth(0).selectOption("studio-qa-b");
  await pointStudio.locator("select").nth(1).selectOption("variance-report");
  await pointStudio.locator("select").nth(0).selectOption("studio-qa-a");
  await pointStudio.locator("select").nth(1).selectOption("dashboard-hero");
  checks.push({
    name: "project-and-shot-switching",
    passed: await pointStudio.locator("select").nth(0).inputValue() === "studio-qa-a"
      && await pointStudio.locator("select").nth(1).inputValue() === "dashboard-hero"
  });

  await page.screenshot({ path: pointStudioPath, fullPage: true });
  await page.keyboard.press("Escape");
  await pointStudio.waitFor({ state: "detached" });
  checks.push({ name: "escape-closes-modal", passed: true });

  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".app-shell").waitFor();
  await page.getByRole("button", { name: "Dashboard hero" }).click();
  await page.waitForFunction(() => { const image = document.querySelector(".stage img"); return image instanceof HTMLImageElement && image.naturalWidth > 0; });
  for (const asset of ["Framed", "Diff", "Baseline"]) {
    await page.getByRole("button", { name: asset, exact: true }).click();
    await page.waitForFunction(() => { const image = document.querySelector(".stage img"); return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0; });
    checks.push({ name: `${asset.toLowerCase()}-artifact-renders`, passed: true });
  }
  const unmountImage = await page.locator(".stage img").getAttribute("src");
  await page.getByRole("button", { name: "Takes" }).click();
  await page.locator(".runs-view").waitFor();
  await page.waitForFunction(() => { const image = document.querySelector(".compare-current"); return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0; });
  await page.waitForFunction(() => { const image = document.querySelector(".compare-baseline"); return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0; });
  checks.push({ name: "authenticated-baseline-rendered", passed: true });
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".artifact-strip a")).length === 5 && Array.from(document.querySelectorAll(".artifact-strip a")).every(anchor => anchor.href.startsWith("blob:")));
  const downloadedReport = await page.locator(".artifact-strip a").last().evaluate(async anchor => (await fetch(anchor.href)).json());
  checks.push({ name: "authenticated-report-download", passed: downloadedReport.comparison.baselineExists === true });
  checks.push({ name: "artifact-object-url-revoked-on-unmount", passed: await page.evaluate(url => window.__qaRevokedUrls.includes(url), unmountImage) });
  checks.push({ name: "run-history", passed: await page.locator(".run-row").count() >= 2 });

  await page.getByRole("button", { name: "Projects" }).click();
  await page.locator(".projects-view").waitFor();
  checks.push({ name: "project-manager", passed: await page.locator(".project-record").count() === 2 });

  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator(".settings-view").waitFor();
  checks.push({ name: "runtime-diagnostics", passed: await page.locator(".health-row").count() === 4 });

  await page.getByRole("button", { name: "Projects" }).click();
  const addRepository = page.getByRole("button", { name: "Add repository" });
  await addRepository.focus();
  await addRepository.click();
  let onboardingDialog = page.getByRole("dialog", { name: "Add repository project" });
  await onboardingDialog.waitFor();
  const rootInput = onboardingDialog.getByLabel("Repository root");
  checks.push({
    name: "guided-onboarding-open-and-initial-focus",
    passed: await rootInput.evaluate((element) => element === document.activeElement)
  });

  await page.keyboard.press("Escape");
  await onboardingDialog.waitFor({ state: "detached" });
  checks.push({
    name: "guided-onboarding-cancel-and-focus-restoration",
    passed: await addRepository.evaluate((element) => element === document.activeElement)
  });
  await addRepository.click();
  onboardingDialog = page.getByRole("dialog", { name: "Add repository project" });
  await onboardingDialog.waitFor();

  await onboardingDialog.getByLabel("Repository root").fill(path.join(disposableRoot, "missing-repository"));
  expectHttpFailure = true;
  await onboardingDialog.getByRole("button", { name: "Inspect repository" }).first().click();
  await onboardingDialog.getByRole("alert").waitFor();
  checks.push({
    name: "guided-inspection-failure",
    passed: /does not exist|not a directory/i.test(await onboardingDialog.getByRole("alert").innerText())
  });
  expectHttpFailure = false;

  await onboardingDialog.getByLabel("Repository root").fill(onboardingSuccess);
  await onboardingDialog.getByRole("button", { name: "Inspect repository" }).first().click();
  await onboardingDialog.getByRole("list", { name: "Detected launch candidates" }).waitFor();
  const candidateButtons = onboardingDialog.locator(".onboarding-candidate");
  checks.push({
    name: "guided-ranked-plan-evidence",
    passed: await candidateButtons.count() >= 2 && await onboardingDialog.locator(".onboarding-evidence").count() >= 2
  });
  await candidateButtons.filter({ hasText: "Vite development server" }).click();
  const commandInput = onboardingDialog.getByLabel("Start command");
  const viteCommand = await commandInput.inputValue();
  await candidateButtons.filter({ hasText: "Node application server" }).click();
  const staticCommand = await commandInput.inputValue();
  checks.push({
    name: "guided-candidate-switching",
    passed: viteCommand !== staticCommand && /serve/i.test(staticCommand)
  });

  await onboardingDialog.getByLabel("Project name").fill("Guided QA App");
  await commandInput.fill("${PHOTOSHOOT_NODE} server.mjs --host 127.0.0.1 --port ${PHOTOSHOOT_PORT}");
  await onboardingDialog.getByLabel("Working directory").fill("app");
  await onboardingDialog.getByLabel("Target URL").fill("http://127.0.0.1:${PHOTOSHOOT_PORT}/");
  await onboardingDialog.getByLabel("Readiness path").fill("/health");
  await onboardingDialog.getByLabel("Initial scene route").fill("/#/qa");
  const environmentJson = onboardingDialog.getByLabel("Environment JSON");
  await environmentJson.fill("{ malformed");
  await onboardingDialog.getByRole("button", { name: "Review exact plan" }).click();
  await onboardingDialog.getByRole("alert").waitFor();
  checks.push({
    name: "guided-malformed-environment-json",
    passed: /malformed/i.test(await onboardingDialog.getByRole("alert").innerText())
  });
  await environmentJson.fill('{"QA_MODE":"guided"}');
  await onboardingDialog.getByRole("button", { name: "Review exact plan" }).click();
  await onboardingDialog.getByLabel("Exact reviewed fingerprints").waitFor();
  checks.push({
    name: "guided-preview-no-execution-or-writes",
    passed: !(await fs.stat(path.join(onboardingSuccess, ".photoshoot")).catch(() => undefined))
  });
  checks.push({
    name: "guided-exact-fingerprint-review",
    passed: await onboardingDialog.getByLabel("Exact reviewed fingerprints").locator("code").count() === 3
  });

  const trust = onboardingDialog.getByRole("checkbox", { name: /I reviewed and accept/i });
  await trust.check();
  await onboardingDialog.getByLabel("Description").fill("Edited after review");
  checks.push({
    name: "guided-edit-invalidates-confirmation",
    passed: await onboardingDialog.getByLabel("Exact reviewed fingerprints").count() === 0
      && await onboardingDialog.getByRole("checkbox", { name: /I reviewed and accept/i }).count() === 0
  });
  await onboardingDialog.getByRole("button", { name: "Review exact plan" }).click();
  await onboardingDialog.getByLabel("Exact reviewed fingerprints").waitFor();
  await onboardingDialog.getByRole("checkbox", { name: /I reviewed and accept/i }).check();

  const lastButton = onboardingDialog.getByRole("button", { name: "Create reviewed project" });
  await lastButton.focus();
  await page.keyboard.press("Tab");
  checks.push({
    name: "guided-keyboard-focus-containment",
    passed: await onboardingDialog.getByRole("button", { name: "Close" }).evaluate((element) => element === document.activeElement)
  });

  const launchResponse = page.waitForResponse((response) => response.url().endsWith("/api/onboarding/test") && response.request().method() === "POST");
  await onboardingDialog.getByRole("button", { name: "Test launch & cleanup" }).click();
  const launchBody = await (await launchResponse).json();
  await onboardingDialog.locator(".onboarding-test.is-pass").waitFor();
  let cleaned = false;
  try {
    await fetch(launchBody.readyUrl, { signal: AbortSignal.timeout(500) });
  } catch {
    cleaned = true;
  }
  checks.push({
    name: "guided-launch-success-and-owned-cleanup",
    passed: launchBody.passed === true && launchBody.owned === true && launchBody.cleanup === "stopped" && cleaned
  });

  await page.screenshot({ path: onboardingPath, fullPage: true });
  await onboardingDialog.getByRole("button", { name: "Create reviewed project" }).click();
  await onboardingDialog.waitFor({ state: "detached" });
  const createdProject = JSON.parse(await fs.readFile(path.join(onboardingSuccess, ".photoshoot", "project.json"), "utf8"));
  checks.push({
    name: "guided-reviewed-project-creation-and-selection",
    passed: createdProject.id === "guided-qa-app" && await page.getByText("Guided QA App", { exact: true }).count() >= 1
  });
  checks.push({
    name: "guided-atomic-create-no-stage-leftover",
    passed: (await fs.readdir(onboardingSuccess)).every((name) => !name.startsWith(".photoshoot-stage-"))
  });

  await page.getByRole("button", { name: "Projects" }).click();
  await page.getByRole("button", { name: "Add repository" }).click();
  onboardingDialog = page.getByRole("dialog", { name: "Add repository project" });
  await onboardingDialog.getByLabel("Repository root").fill(onboardingConflict);
  await onboardingDialog.getByRole("button", { name: "Inspect repository" }).first().click();
  await onboardingDialog.getByRole("button", { name: "Review exact plan" }).click();
  await onboardingDialog.getByText("Conflicting files are blocked", { exact: false }).waitFor();
  checks.push({
    name: "guided-existing-configuration-conflict",
    passed: await onboardingDialog.getByText("Conflicting files are blocked", { exact: false }).isVisible()
      && !(await onboardingDialog.getByRole("button", { name: "Create reviewed project" }).isEnabled())
  });
  const dialogOverflow = await onboardingDialog.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
  checks.push({ name: "guided-dialog-no-horizontal-overflow", passed: !dialogOverflow });
  await page.keyboard.press("Escape");
  await onboardingDialog.waitFor({ state: "detached" });

  await page.getByRole("button", { name: "Add repository" }).click();
  onboardingDialog = page.getByRole("dialog", { name: "Add repository project" });
  await onboardingDialog.getByLabel("Repository root").fill(onboardingFailure);
  await onboardingDialog.getByRole("button", { name: "Inspect repository" }).first().click();
  await onboardingDialog.getByRole("button", { name: "Review exact plan" }).click();
  await onboardingDialog.getByRole("checkbox", { name: /I reviewed and accept/i }).check();
  await onboardingDialog.getByRole("button", { name: "Test launch & cleanup" }).click();
  await onboardingDialog.locator(".onboarding-test.is-fail").waitFor();
  checks.push({
    name: "guided-launch-failure-diagnostics-and-cleanup",
    passed: /guided launch failure diagnostic/i.test(await onboardingDialog.locator(".onboarding-test.is-fail").innerText())
      && await onboardingDialog.getByText("Target log tail").count() === 1
  });
  await page.keyboard.press("Escape");
  await onboardingDialog.waitFor({ state: "detached" });

  const overflow = await page.evaluate(() => ({
    horizontal: document.documentElement.scrollWidth > window.innerWidth + 1,
    vertical: document.documentElement.scrollHeight > window.innerHeight + 1
  }));
  checks.push({ name: "viewport-fit", passed: !overflow.horizontal && !overflow.vertical, detail: overflow });

  report = {
    verifiedAt: new Date().toISOString(),
    method: process.env.PHOTOSHOOT_QA_VITE === "1"
      ? "Playwright Chromium Vite development proxy with disposable repositories"
      : "Playwright Chromium production build with disposable repositories",
    origin,
    studioOrigin,
    apiTokenEnabled: true,
    viewport: { width: 1500, height: 940, deviceScaleFactor: 1 },
    disposableRoot,
    screenshot: screenshotPath,
    rawEditorScreenshot: rawEditorPath,
    pointStudioScreenshot: pointStudioPath,
    onboardingScreenshot: onboardingPath,
    consoleErrors,
    expectedConsoleErrors,
    checks,
    passed: checks.every((check) => check.passed) && consoleErrors.length === 0
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) throw new Error("Studio QA reported one or more failed checks.");
} catch (error) {
  const diagnostics = path.join(validationDirectory, `studio-diagnostics-${Date.now()}`);
  await fs.mkdir(diagnostics, { recursive: true });
  await page?.screenshot({ path: path.join(diagnostics, "studio.png"), fullPage: true }).catch(() => undefined);
  await fs.cp(runtimeHome, path.join(diagnostics, "runtime"), { recursive: true }).catch(() => undefined);
  report ??= {
    verifiedAt: new Date().toISOString(),
    method: process.env.PHOTOSHOOT_QA_VITE === "1"
      ? "Playwright Chromium Vite development proxy with disposable repositories"
      : "Playwright Chromium production build with disposable repositories",
    origin,
    disposableRoot,
    consoleErrors,
    serverLogs,
    checks,
    passed: false,
    error: error instanceof Error ? error.stack || error.message : String(error)
  };
  await fs.mkdir(validationDirectory, { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  throw error;
} finally {
  await browser?.close();
  await vite?.close();
  if (server.exitCode === null) server.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 250));
  await fs.rm(disposableRoot, { recursive: true, force: true });
}
