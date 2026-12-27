import path from "node:path";
import { resolveInsideReal } from "./contained-path.js";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import type {
  LaunchCandidate,
  LaunchConfidence,
  RepositoryEvidence,
  RepositoryInspection
} from "../shared/onboarding.js";
import { sanitizeId } from "../shared/security.js";
import { pathExists } from "./json.js";

const MAX_SCANNED_FILES = 1600;
const MAX_SCAN_DEPTH = 5;
const MAX_TEXT_BYTES = 512_000;
const MAX_PYTHON_READS = 260;
const SKIPPED_DIRECTORIES = new Set([
  ".git", ".hg", ".svn", ".idea", ".vscode", ".venv", "venv", "env",
  "node_modules", "dist", "build", "out", "release", "coverage", ".coverage",
  ".pytest_cache", ".mypy_cache", ".ruff_cache", ".next", ".nuxt", ".svelte-kit",
  ".photoshoot", ".repo-photoshoot", ".photoshoot-runs", "target", "vendor",
  "media", "data", "datasets", "artifacts"
]);

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface ScannedText {
  relativePath: string;
  content: string;
  digest: string;
  size: number;
  truncated: boolean;
}

function slash(value: string): string {
  return value.split(path.sep).join("/");
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function confidence(score: number): LaunchConfidence {
  return score >= 85 ? "high" : score >= 60 ? "medium" : "low";
}

function packageScriptCommand(
  manager: RepositoryInspection["packageManager"],
  scriptName: string,
  forwardedArguments?: string
): string {
  const runner = manager ?? "npm";
  const base = runner === "yarn" ? `yarn ${scriptName}` : `${runner} run ${scriptName}`;
  if (!forwardedArguments) return base;
  return runner === "yarn" ? `${base} ${forwardedArguments}` : `${base} -- ${forwardedArguments}`;
}

function usefulScanFile(relativePath: string): boolean {
  const basename = path.basename(relativePath);
  const extension = path.extname(basename).toLowerCase();
  return basename === "package.json"
    || basename === "pyproject.toml"
    || basename === "manage.py"
    || basename === "Makefile"
    || basename === "tauri.conf.json"
    || /^requirements.*\.txt$/i.test(basename)
    || /^README(?:\.[^.]+)?$/i.test(basename)
    || /^(vite|next)\.config\./i.test(basename)
    || [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".py"].includes(extension);
}

async function scanRepository(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const pending: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }];

  while (pending.length) {
    const current = pending.pop()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(await resolveInsideReal(root, path.relative(root, current.directory)), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => stableCompare(left.name, right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth < MAX_SCAN_DEPTH && !SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) {
          pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = slash(path.relative(root, path.join(current.directory, entry.name)));
      if (usefulScanFile(relative)) files.push(relative);
      if (files.length >= MAX_SCANNED_FILES) return { files: files.sort(), truncated: true };
    }
  }

  return { files: files.sort(), truncated: false };
}

async function readText(root: string, relativePath: string): Promise<ScannedText | undefined> {
  const normalized = slash(relativePath).replace(/^\.\//, "");
  try {
    const filename = await resolveInsideReal(root, normalized);
    const stats = await fs.stat(filename);
    if (!stats.isFile()) return undefined;
    const hash = createHash("sha256");
    const captured: Buffer[] = [];
    let capturedBytes = 0;
    for await (const chunkValue of createReadStream(filename)) {
      const chunk = Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue);
      hash.update(chunk);
      if (capturedBytes < MAX_TEXT_BYTES) {
        const remaining = MAX_TEXT_BYTES - capturedBytes;
        const part = chunk.subarray(0, remaining);
        captured.push(part);
        capturedBytes += part.length;
      }
    }
    return {
      relativePath: normalized,
      content: Buffer.concat(captured).toString("utf8"),
      digest: hash.digest("hex"),
      size: stats.size,
      truncated: stats.size > MAX_TEXT_BYTES
    };
  } catch {
    return undefined;
  }
}

async function detectPackageManager(root: string): Promise<RepositoryInspection["packageManager"]> {
  const has = async (relative: string) => {
    try { return await pathExists(await resolveInsideReal(root, relative)); } catch { return false; }
  };
  if (await has("pnpm-lock.yaml")) return "pnpm";
  if (await has("yarn.lock")) return "yarn";
  if (await has("bun.lock") || await has("bun.lockb")) return "bun";
  if (await has("package-lock.json")) return "npm";
  return undefined;
}

function documentedInitialPath(content?: string): string | undefined {
  if (!content) return undefined;
  for (const match of content.matchAll(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?([^\s`"')<]*)/gi)) {
    const suffix = (match[1] || "/").replace(/[.,;:]+$/, "");
    if (suffix && suffix !== "/") return suffix.startsWith("/") ? suffix : `/${suffix}`;
  }
  return undefined;
}

function documentedLocalOrigin(content?: string): string | undefined {
  if (!content) return undefined;
  const match = content.match(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i)?.[0];
  if (!match) return undefined;
  try {
    const url = new URL(match);
    url.hostname = "127.0.0.1";
    return url.origin;
  } catch {
    return undefined;
  }
}

function scriptEntryPoint(command: string): string | undefined {
  const match = command.match(/(?:^|\s)(?:node|tsx|ts-node)\s+(?:--[^\s]+\s+)*(?:["']([^"']+)["']|([^\s]+))/i);
  return (match?.[1] ?? match?.[2])?.replace(/^\.\//, "");
}

function streamlitEntrypoints(content?: string): string[] {
  if (!content) return [];
  const matches = content.matchAll(/(?:python\s+-m\s+)?streamlit\s+run\s+(?:["'`]([^"'`\s]+)["'`]|([^\s`"']+))/gi);
  return Array.from(matches, (match) => (match[1] ?? match[2]).replace(/^\.\//, ""));
}

function portContract(source?: string): {
  portArgument: boolean;
  hostArgument: boolean;
  portEnvironment: boolean;
  hostEnvironment: boolean;
} {
  const value = source ?? "";
  return {
    portArgument: /--port\b|optionValue\(["']--port["']\)|process\.argv[^\n]{0,120}port/i.test(value),
    hostArgument: /--host\b|optionValue\(["']--host["']\)|process\.argv[^\n]{0,120}host/i.test(value),
    portEnvironment: /process\.env\.PORT|process\.env\[["']PORT["']\]/.test(value),
    hostEnvironment: /process\.env\.HOST|process\.env\[["']HOST["']\]/.test(value)
  };
}

function launchLikeScript(scriptName: string): boolean {
  return /^(?:dev|start|serve(?::[a-z0-9_-]+)?|preview|web(?::[a-z0-9_-]+)?|desktop:dev)$/i.test(scriptName);
}

function addCandidate(
  target: LaunchCandidate[],
  candidate: Omit<LaunchCandidate, "confidence" | "candidateFingerprint">
): void {
  const key = JSON.stringify([
    candidate.workingDirectory,
    candidate.startCommand,
    candidate.url,
    candidate.readyPath,
    candidate.initialPath,
    candidate.environment
  ]);
  if (target.some((existing) => JSON.stringify([
    existing.workingDirectory,
    existing.startCommand,
    existing.url,
    existing.readyPath,
    existing.initialPath,
    existing.environment
  ]) === key)) return;
  const completed = { ...candidate, confidence: confidence(candidate.score) };
  target.push({
    ...completed,
    candidateFingerprint: digest(JSON.stringify(completed))
  });
}

export async function inspectRepository(rootValue: string): Promise<RepositoryInspection> {
  const requestedRoot = path.resolve(rootValue);
  const root = await fs.realpath(requestedRoot).catch(() => requestedRoot);
  const stats = await fs.stat(root).catch(() => undefined);
  if (!stats?.isDirectory()) throw new Error(`Repository root is not a directory: ${root}`);

  const { files: scannedFiles, truncated } = await scanRepository(root);
  const textCache = new Map<string, ScannedText | undefined>();
  const read = async (relativePath: string): Promise<ScannedText | undefined> => {
    const normalized = slash(relativePath).replace(/^\.\//, "");
    try { await resolveInsideReal(root, normalized); } catch { return undefined; }
    if (!textCache.has(normalized)) textCache.set(normalized, await readText(root, normalized));
    return textCache.get(normalized);
  };

  const packageText = await read("package.json");
  let packageJson: PackageJson | undefined;
  let packageWarning: string | undefined;
  if (packageText) {
    if (packageText.truncated) {
      packageWarning = `package.json exceeds the ${MAX_TEXT_BYTES}-byte text-read limit; its full digest is tracked but launch scripts were not parsed.`;
    } else {
      try {
        const parsed = JSON.parse(packageText.content) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          packageWarning = "package.json must contain a JSON object; Node launch detection was skipped.";
        } else {
          packageJson = parsed as PackageJson;
        }
      } catch {
        packageWarning = "package.json is malformed JSON; Node launch detection was skipped.";
      }
    }
  }

  const packageManager = await detectPackageManager(root);
  const scripts = Object.fromEntries(
    Object.entries(packageJson?.scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
  const dependencies: Record<string, string> = {
    ...(packageJson?.dependencies ?? {}),
    ...(packageJson?.devDependencies ?? {})
  };
  const evidence: RepositoryEvidence[] = [];
  const warnings: string[] = [];
  const candidates: LaunchCandidate[] = [];

  if (packageWarning) warnings.push(packageWarning);

  if (packageText) evidence.push({ path: "package.json", kind: "manifest", detail: "Detected Node package metadata and launch scripts." });
  const managerFile = packageManager === "pnpm"
    ? "pnpm-lock.yaml"
    : packageManager === "yarn"
      ? "yarn.lock"
      : packageManager === "bun"
        ? await pathExists(path.join(root, "bun.lock")) ? "bun.lock" : "bun.lockb"
        : packageManager === "npm"
          ? "package-lock.json"
          : undefined;
  if (managerFile) evidence.push({ path: managerFile, kind: "manifest", detail: `Detected ${packageManager} lockfile.` });

  const readmePath = scannedFiles.find((filename) => /^README(?:\.[^.]+)?$/i.test(path.basename(filename)) && !filename.includes("/"));
  const readmeText = readmePath ? (await read(readmePath))?.content : undefined;
  const readmeRecord = readmePath ? await read(readmePath) : undefined;
  if (readmeRecord?.truncated) {
    warnings.push(`${readmePath} exceeds the ${MAX_TEXT_BYTES}-byte text-read limit; only its bounded prefix was inspected and its full digest is tracked.`);
  }
  const makefilePath = scannedFiles.find((filename) => path.basename(filename) === "Makefile" && !filename.includes("/"));
  const makefileText = makefilePath ? (await read(makefilePath))?.content : undefined;
  const commandDocumentation = [readmeText, makefileText].filter(Boolean).join("\n");
  const initialPath = documentedInitialPath(commandDocumentation) ?? "/";
  const documentedOrigin = documentedLocalOrigin(commandDocumentation);

  const pyprojectPath = scannedFiles.find((filename) => filename === "pyproject.toml");
  const pyprojectText = pyprojectPath ? (await read(pyprojectPath))?.content : undefined;
  const requirementPaths = scannedFiles.filter((filename) => /^requirements.*\.txt$/i.test(path.basename(filename)));
  const requirementTexts = await Promise.all(requirementPaths.slice(0, 12).map(async (filename) => (await read(filename))?.content));
  const pythonDependencyText = [pyprojectText, ...requirementTexts].filter(Boolean).join("\n");

  if (pyprojectPath) evidence.push({ path: pyprojectPath, kind: "manifest", detail: "Detected Python project metadata." });
  for (const filename of requirementPaths.slice(0, 12)) {
    evidence.push({ path: filename, kind: "manifest", detail: "Detected Python dependency metadata." });
  }
  if (makefilePath) evidence.push({ path: makefilePath, kind: "script", detail: "Inspected documented Make targets without executing them." });
  for (const filename of scannedFiles) {
    if (/^vite\.config\./i.test(path.basename(filename))) {
      evidence.push({ path: filename, kind: "configuration", detail: "Detected Vite configuration." });
    } else if (/^next\.config\./i.test(path.basename(filename))) {
      evidence.push({ path: filename, kind: "configuration", detail: "Detected Next.js configuration." });
    } else if (filename === "src-tauri/tauri.conf.json" || filename.endsWith("/src-tauri/tauri.conf.json")) {
      evidence.push({ path: filename, kind: "configuration", detail: "Detected a Tauri wrapper; use its web development surface for this runner." });
    }
  }

  const existingConfiguration = await pathExists(path.join(root, ".photoshoot"));
  if (existingConfiguration) {
    evidence.push({ path: ".photoshoot", kind: "existing-config", detail: "Repository already contains a .photoshoot path." });
    warnings.push("An existing .photoshoot path is always a guided-onboarding conflict and will not be overwritten.");
  }

  for (const [scriptName, rawCommand] of Object.entries(scripts)) {
    const command = rawCommand.trim();
    if (!command || !launchLikeScript(scriptName)) continue;

    const invokesVite = /\bvite\b/i.test(command) && !/\bvitest\b/i.test(command);
    if (invokesVite) {
      addCandidate(candidates, {
        id: sanitizeId(`vite-${scriptName}`),
        name: `${scriptName} · Vite development server`,
        framework: "vite",
        score: invokesVite ? 98 : 86,
        workingDirectory: ".",
        startCommand: packageScriptCommand(packageManager, scriptName, "--host 127.0.0.1 --port ${PHOTOSHOOT_PORT}"),
        url: "http://127.0.0.1:${PHOTOSHOOT_PORT}",
        readyPath: "/",
        initialPath,
        evidence: [
          { path: "package.json", kind: "script", detail: `Script '${scriptName}' resolves to '${command}'.` },
          ...(dependencies.vite ? [{ path: "package.json", kind: "dependency" as const, detail: `Declares Vite dependency ${dependencies.vite}.` }] : [])
        ],
        warnings: []
      });
      continue;
    }

    const invokesNext = /\bnext\s+(?:dev|start)\b/i.test(command);
    if (invokesNext) {
      addCandidate(candidates, {
        id: sanitizeId(`next-${scriptName}`),
        name: `${scriptName} · Next.js development server`,
        framework: "next",
        score: /\bnext\s+dev\b/i.test(command) ? 95 : 82,
        workingDirectory: ".",
        startCommand: packageScriptCommand(packageManager, scriptName, "--hostname 127.0.0.1 --port ${PHOTOSHOOT_PORT}"),
        url: "http://127.0.0.1:${PHOTOSHOOT_PORT}",
        readyPath: "/",
        initialPath,
        evidence: [
          { path: "package.json", kind: "script", detail: `Script '${scriptName}' resolves to '${command}'.` },
          ...(dependencies.next ? [{ path: "package.json", kind: "dependency" as const, detail: `Declares Next.js dependency ${dependencies.next}.` }] : [])
        ],
        warnings: ["Confirm that the selected route does not require production-only services or credentials."]
      });
      continue;
    }

    const entrypoint = scriptEntryPoint(command);
    if (!entrypoint) continue;
    const source = await read(entrypoint);
    const contract = portContract(source?.content);
    const forwarded = contract.portArgument
      ? [contract.hostArgument ? "--host 127.0.0.1" : "", "--port ${PHOTOSHOOT_PORT}"].filter(Boolean).join(" ")
      : undefined;
    const environment = !contract.portArgument && contract.portEnvironment
      ? { PORT: "${PHOTOSHOOT_PORT}", ...(contract.hostEnvironment ? { HOST: "127.0.0.1" } : {}) }
      : undefined;
    const configurable = Boolean(forwarded || environment);
    const score = configurable
      ? scriptName === "serve" || scriptName === "dev" ? 92 : 86
      : documentedOrigin ? 68 : 52;
    addCandidate(candidates, {
      id: sanitizeId(`node-${scriptName}-${entrypoint}`),
      name: `${scriptName} · Node application server`,
      framework: configurable ? "static-node" : "node-script",
      score,
      workingDirectory: ".",
      startCommand: packageScriptCommand(packageManager, scriptName, forwarded),
      url: configurable ? "http://127.0.0.1:${PHOTOSHOOT_PORT}" : documentedOrigin ?? "http://127.0.0.1:8000",
      readyPath: "/",
      initialPath,
      environment,
      evidence: [
        { path: "package.json", kind: "script", detail: `Script '${scriptName}' resolves to '${command}'.` },
        ...(source ? [{ path: source.relativePath, kind: "entrypoint" as const, detail: configurable ? "Entrypoint exposes configurable loopback host or port input." : "Entrypoint was inspected but a configurable port was not proven." }] : [])
      ],
      warnings: configurable ? [] : ["A free-port contract was not proven. Review the fixed URL and command before execution."]
    });
  }

  const streamlitDependency = /(?:^|[\s"'])streamlit(?:[<>=~!\s"']|$)/im.test(pythonDependencyText);
  const documentedStreamlit = streamlitEntrypoints(commandDocumentation);
  const streamlitSources: ScannedText[] = [];
  for (const filename of scannedFiles.filter((item) => item.endsWith(".py")).slice(0, MAX_PYTHON_READS)) {
    const source = await read(filename);
    if (!source) continue;
    if (/\b(?:import\s+streamlit|from\s+streamlit\s+import)\b/.test(source.content)) streamlitSources.push(source);
  }
  const streamlitEntries = Array.from(new Set([
    ...documentedStreamlit,
    ...streamlitSources
      .filter((source) => /\b(?:st|streamlit)\.(?:set_page_config|title|header|sidebar|write|markdown)\b/.test(source.content))
      .map((source) => source.relativePath)
  ]));
  for (const entrypoint of streamlitEntries) {
    const normalized = slash(entrypoint);
    const documented = documentedStreamlit.includes(normalized);
    const sourceDetected = streamlitSources.some((source) => source.relativePath === normalized);
    addCandidate(candidates, {
      id: sanitizeId(`streamlit-${normalized}`),
      name: `${normalized} · Streamlit application`,
      framework: "streamlit",
      score: documented && sourceDetected ? 98 : documented || streamlitDependency ? 92 : 86,
      workingDirectory: ".",
      startCommand: `python -m streamlit run "${normalized}" --server.address 127.0.0.1 --server.port ${"${PHOTOSHOOT_PORT}"} --server.headless true --browser.gatherUsageStats false`,
      url: "http://127.0.0.1:${PHOTOSHOOT_PORT}",
      readyPath: "/_stcore/health",
      initialPath: "/",
      environment: normalized.startsWith("src/")
        ? { PYTHONPATH: "${PROJECT_ROOT}${PATH_SEPARATOR}${PROJECT_ROOT}/src" }
        : undefined,
      evidence: [
        ...(documented && (readmePath || makefilePath)
          ? [{ path: readmePath ?? makefilePath!, kind: "documentation" as const, detail: `Documents '${normalized}' as a Streamlit entry point.` }]
          : []),
        ...(sourceDetected
          ? [{ path: normalized, kind: "entrypoint" as const, detail: "Imports Streamlit and exposes application UI calls." }]
          : []),
        ...(streamlitDependency
          ? [{ path: pyprojectPath ?? requirementPaths[0] ?? "Python dependencies", kind: "dependency" as const, detail: "Streamlit is referenced by Python dependency metadata." }]
          : [])
      ],
      warnings: ["Confirm that deterministic sample data is available and no production credentials are required."]
    });
  }

  const managePath = scannedFiles.find((filename) => filename === "manage.py" || filename.endsWith("/manage.py"));
  const djangoDependency = /(?:^|[\s"'])django(?:[<>=~!\s"']|$)/im.test(pythonDependencyText);
  if (managePath) {
    const directory = slash(path.posix.dirname(managePath));
    addCandidate(candidates, {
      id: sanitizeId(`django-${directory}`),
      name: `${directory === "." ? "root" : directory} · Django development server`,
      framework: "django",
      score: djangoDependency ? 84 : 78,
      workingDirectory: directory === "." ? "." : directory,
      startCommand: `python manage.py runserver 127.0.0.1:${"${PHOTOSHOOT_PORT}"} --noreload`,
      url: "http://127.0.0.1:${PHOTOSHOOT_PORT}",
      readyPath: "/",
      initialPath,
      evidence: [
        { path: managePath, kind: "entrypoint", detail: "Detected a Django manage.py entry point." },
        ...(djangoDependency
          ? [{ path: pyprojectPath ?? requirementPaths[0] ?? "Python dependencies", kind: "dependency" as const, detail: "Django is referenced by Python dependency metadata." }]
          : [])
      ],
      warnings: [
        "Review environment variables, migrations, deterministic fixtures, and authentication before execution.",
        "The generated command disables the autoreloader so Repo Photoshoot can own one predictable process tree."
      ]
    });
  }

  if (!candidates.length && packageText) {
    addCandidate(candidates, {
      id: "custom-node",
      name: "Custom local Node plan",
      framework: "custom",
      score: documentedOrigin ? 45 : 25,
      workingDirectory: ".",
      startCommand: undefined,
      url: documentedOrigin ?? "http://127.0.0.1:8000",
      readyPath: "/",
      initialPath,
      evidence: [{ path: "package.json", kind: "manifest", detail: "Node metadata exists, but no supported configurable launch script was proven." }],
      warnings: ["Enter and review the exact command, URL, and readiness path before execution."]
    });
  }

  candidates.sort((left, right) => right.score - left.score || stableCompare(left.name, right.name));
  if (truncated) warnings.push(`Repository scan reached the ${MAX_SCANNED_FILES}-file safety limit; detection evidence may be incomplete.`);
  if (!candidates.length) warnings.push("No supported launch plan was detected. Enter and review a custom loopback plan.");

  for (const filename of scannedFiles) await read(filename);
  const textDigests = Array.from(textCache.values())
    .filter((entry): entry is ScannedText => Boolean(entry))
    .sort((left, right) => stableCompare(left.relativePath, right.relativePath))
    .map((entry) => ({ path: entry.relativePath, digest: entry.digest, size: entry.size }));
  const fingerprint = digest(JSON.stringify({
    root,
    scannedFiles,
    packageManager,
    existingConfiguration,
    evidence,
    candidates,
    textDigests,
    truncated
  }));

  return {
    root,
    repositoryName: packageJson?.name?.trim() || path.basename(root),
    packageManager,
    existingConfiguration,
    candidates,
    evidence,
    warnings,
    fingerprint
  };
}
