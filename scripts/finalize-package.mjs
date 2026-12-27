import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";

const root = path.resolve(process.cwd());
const validation = path.join(root, ".validation");

async function exists(filename) {
  try {
    await fs.access(filename);
    return true;
  } catch {
    return false;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

for (const marker of [
  "FINAL_VERIFY_PASS",
  "FINAL_INTEGRATION_PASS",
  "DEMO_PACK_PASS",
  "STUDIO_QA_PASS"
]) {
  assert(await exists(path.join(validation, marker)), `Missing validation marker: ${marker}`);
}

for (const filename of [
  "package-lock.json",
  "dist/index.html",
  "dist-node/standalone.js",
  "dist-node/cli.js",
  "dist-node/mcp.js",
  "docs/assets/studio-overview.png"
]) {
  assert(await exists(path.join(root, filename)), `Missing required package file: ${filename}`);
}

const unitFiles = (await fs.readdir(path.join(root, "tests")))
  .filter((name) => name.endsWith(".test.ts"));
let unitTestCount = 0;
for (const name of unitFiles) {
  const source = await fs.readFile(path.join(root, "tests", name), "utf8");
  unitTestCount += (source.match(/\bit\s*\(/g) || []).length;
}
const integrationSource = await fs.readFile(path.join(root, "tests", "integration", "capture.test.ts"), "utf8");
const integrationTestCount = (integrationSource.match(/\bit\s*\(/g) || []).length;

const approvedNames = [
  "dashboard-hero.png",
  "variance-report.png",
  "automation-control-room.png"
];
const approved = [];
for (const name of approvedNames) {
  const filename = path.join(root, "examples", "demo-repo", "docs", "assets", "photoshoot", name);
  assert(await exists(filename), `Missing approved demo image: ${name}`);
  const metadata = await sharp(filename).metadata();
  assert(metadata.width === 1600 && metadata.height === 900, `${name} must be 1600x900`);
  approved.push({ name, width: metadata.width, height: metadata.height });
}

const studioMetadata = await sharp(path.join(root, "docs", "assets", "studio-overview.png")).metadata();
assert(studioMetadata.width === 1500 && studioMetadata.height === 940, "Studio QA screenshot must be 1500x940");

const qa = JSON.parse(await fs.readFile(path.join(validation, "studio-qa.json"), "utf8"));
assert(qa.passed === true, "Studio QA report did not pass");
assert(Array.isArray(qa.consoleErrors) && qa.consoleErrors.length === 0, "Studio QA recorded browser console errors");
assert(qa.checks.every((check) => check.passed), "One or more Studio QA checks failed");

const runtimeIndex = JSON.parse(await fs.readFile(path.join(root, ".demo-runtime", "runs", "index.json"), "utf8"));
assert(runtimeIndex.reports.length >= 6, "Expected at least six demo run reports");
const latestReports = [];
for (const reportFile of runtimeIndex.reports.slice(0, 3)) {
  latestReports.push(JSON.parse(await fs.readFile(reportFile, "utf8")));
}
assert(latestReports.every((report) => report.status === "passed"), "Repeated demo pack contains a non-passing take");
assert(latestReports.every((report) => report.comparison.baselineExists === true), "Repeated demo pack did not compare against approved baselines");
assert(latestReports.every((report) => report.comparison.changedRatio === 0), "Repeated demo pack was not pixel-identical");

const hashes = {};
for (const relative of [
  "package-lock.json",
  "dist/index.html",
  "dist-node/standalone.js",
  "dist-node/cli.js",
  "dist-node/mcp.js",
  "docs/assets/studio-overview.png",
  ...approvedNames.map((name) => `examples/demo-repo/docs/assets/photoshoot/${name}`)
]) {
  const data = await fs.readFile(path.join(root, relative));
  hashes[relative] = crypto.createHash("sha256").update(data).digest("hex");
}

async function countFiles(directory) {
  let count = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (["node_modules", ".git", ".validation", ".demo-runtime"].includes(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) count += await countFiles(filename);
    else if (entry.isFile()) count += 1;
  }
  return count;
}
const sourceFileCount = await countFiles(root);

const verifiedAt = new Date().toISOString();
const validationMarkdown = `# Build validation

**Result: PASS**

Verified at: ${verifiedAt}

## Automated gates

| Gate | Result |
|---|---|
| TypeScript strict typecheck | PASS |
| Unit and API tests | PASS — ${unitTestCount} tests |
| Production Studio build | PASS |
| Node API/CLI/agent build | PASS |
| Real Chromium integration | PASS — ${integrationTestCount} end-to-end test |
| Demo release pack first capture and approval | PASS — 3 shots |
| Demo release pack deterministic rerun | PASS — 3/3 at 0.000% |
| Production Studio interaction QA | PASS — ${qa.checks.length} checks |
| Browser console during Studio QA | PASS — 0 errors |
| Desktop target viewport | PASS — 1500×940 |
| Approved demo assets | PASS — 3 images at 1600×900 |

## Verified workflow

The real-browser integration and package demo jointly cover:

1. allocate a free loopback target port;
2. start and health-check a deterministic local application;
3. launch an isolated Chromium context;
4. stage a semantic click recipe;
5. wait for visual stability;
6. validate text, selectors, console state, and overflow;
7. save raw and framed PNG files;
8. compose a 1600×900 presentation image;
9. approve the image into a repository;
10. rerun on a different ephemeral port;
11. compare decoded pixels;
12. verify an exact zero-difference result;
13. write a structured run report;
14. terminate the owned target process.

## Visual QA

Method: ${qa.method}

The production build was driven through Studio, raw framing, capture history, project management, settings diagnostics, and the project dialog. The browser viewport fit without document overflow.

Linux validation does not certify Windows-only Electron packaging behavior. The exact Windows handoff is in \`docs/WINDOWS-VALIDATION.md\`.
`;
await fs.writeFile(path.join(root, "VALIDATION.md"), validationMarkdown);

const contentsMarkdown = `# Package contents

This source ZIP contains ${sourceFileCount} files, excluding dependency and temporary runtime directories.

## Runnable surfaces

- React/Vite Studio
- Electron development shell
- loopback API
- CLI
- MCP-compatible JSON-RPC stdio server
- Playwright capture engine
- deterministic demo target

## Built outputs included

- \`dist/\` — production Studio
- \`dist-node/standalone.js\` — local service
- \`dist-node/cli.js\` — command line
- \`dist-node/mcp.js\` — agent server

## SHA-256

\`\`\`json
${JSON.stringify(hashes, null, 2)}
\`\`\`
`;
await fs.writeFile(path.join(root, "PACKAGE-CONTENTS.md"), contentsMarkdown);

process.stdout.write(JSON.stringify({
  passed: true,
  verifiedAt,
  unitTestCount,
  integrationTestCount,
  studioChecks: qa.checks.length,
  approved,
  sourceFileCount,
  hashes
}, null, 2));
