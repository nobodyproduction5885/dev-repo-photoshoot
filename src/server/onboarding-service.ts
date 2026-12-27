import path from "node:path";
import { resolveInsideReal } from "./contained-path.js";
import fs from "node:fs/promises";
import type { Stats } from "node:fs";
import type {
  ApplyOnboardingRequest,
  ApplyOnboardingResult,
  LaunchFramework,
  LaunchPlan,
  LaunchTestResult,
  OnboardingProjectDraft,
  ProjectConfigurationPreview,
  RepositoryInspection,
  TestLaunchRequest
} from "../shared/onboarding.js";
import type { LoadedProject } from "../shared/types.js";
import { isRelativeTargetPath } from "../shared/schema.js";
import { assertSafeTargetUrl } from "../shared/security.js";
import { inspectRepository } from "./repository-inspector.js";
import { HttpError } from "./errors.js";
import { fingerprint } from "./fingerprint.js";
import {
  applyProjectConfiguration,
  previewProjectConfiguration,
  type CreateProjectInput
} from "./project-create.js";
import { startTarget, TargetLaunchError } from "./target-process.js";
import type { ProjectStore } from "./project-store.js";
import type { WorkspaceRegistry } from "./workspace.js";

const FRAMEWORKS = new Set<LaunchFramework>([
  "vite",
  "next",
  "static-node",
  "streamlit",
  "django",
  "node-script",
  "custom"
]);

const ALLOWED_VARIABLES = new Set(["PHOTOSHOOT_PORT", "PHOTOSHOOT_NODE", "PROJECT_ROOT", "PATH_SEPARATOR"]);
const OWNED_ENVIRONMENT_KEYS = new Set(["PHOTOSHOOT_PORT", "PHOTOSHOOT_NODE_BINARY", "PROJECT_ROOT"]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(`${label} is required.`, 400, "INVALID_ONBOARDING_INPUT");
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  if (unexpected.length) {
    throw new HttpError(
      `${label} contains unexpected field${unexpected.length === 1 ? "" : "s"}: ${unexpected.join(", ")}`,
      400,
      "UNEXPECTED_ONBOARDING_FIELD",
      { label, fields: unexpected }
    );
  }
}

function validateTemplate(value: string, label: string): void {
  const unknown = Array.from(value.matchAll(/\$\{([^}]+)\}/g))
    .map((match) => match[1])
    .filter((name) => !ALLOWED_VARIABLES.has(name));
  if (unknown.length) {
    throw new HttpError(
      `${label} contains unsupported variable${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
      400,
      "UNSUPPORTED_TEMPLATE_VARIABLE",
      { label, variables: unknown }
    );
  }
}

function materializeUrl(value: string): string {
  return value
    .replaceAll("${PHOTOSHOOT_PORT}", "43123")
    .replaceAll("${PHOTOSHOOT_NODE}", "node")
    .replaceAll("${PROJECT_ROOT}", "repository")
    .replaceAll("${PATH_SEPARATOR}", path.delimiter);
}

function requiredString(value: unknown, label: string, maximum = 4000): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result) throw new HttpError(`${label} is required.`, 400, "INVALID_ONBOARDING_INPUT");
  if (result.length > maximum) throw new HttpError(`${label} is too long.`, 400, "INVALID_ONBOARDING_INPUT");
  return result;
}

function optionalString(value: unknown, label: string, maximum = 4000): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const result = requiredString(value, label, maximum);
  return result || undefined;
}

function normalizeEnvironment(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError("plan.environment must be an object of string values.", 400, "INVALID_ENVIRONMENT");
  }
  const output: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(key) || ["__proto__", "prototype", "constructor"].includes(key)) {
      throw new HttpError(`Invalid environment variable name: ${key}`, 400, "INVALID_ENVIRONMENT_KEY");
    }
    if (OWNED_ENVIRONMENT_KEYS.has(key.toUpperCase())) {
      throw new HttpError(`Environment variable '${key}' is owned by Repo Photoshoot.`, 400, "RESERVED_ENVIRONMENT_KEY");
    }
    if (typeof entry !== "string") {
      throw new HttpError(`Environment value '${key}' must be a string.`, 400, "INVALID_ENVIRONMENT_VALUE");
    }
    if (entry.length > 8000) throw new HttpError(`Environment value '${key}' is too long.`, 400, "INVALID_ENVIRONMENT_VALUE");
    validateTemplate(entry, `Environment value ${key}`);
    output[key] = entry;
  }
  return Object.keys(output).length ? Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right))) : undefined;
}

async function normalizeDraft(value: unknown): Promise<OnboardingProjectDraft> {
  const raw = record(value, "draft");
  assertAllowedKeys(raw, new Set(["root", "name", "id", "description", "plan"]), "draft");
  const requestedRoot = path.resolve(requiredString(raw.root, "draft.root", 16000));
  let rootStats: Stats;
  try {
    rootStats = await fs.stat(requestedRoot);
  } catch {
    throw new HttpError(`Repository root does not exist: ${requestedRoot}`, 400, "REPOSITORY_NOT_FOUND");
  }
  if (!rootStats.isDirectory()) throw new HttpError(`Repository root is not a directory: ${requestedRoot}`, 400, "INVALID_REPOSITORY_ROOT");
  const root = await fs.realpath(requestedRoot);

  const planRaw = record(raw.plan, "draft.plan");
  assertAllowedKeys(planRaw, new Set([
    "candidateId", "candidateFingerprint", "framework", "workingDirectory", "startCommand",
    "url", "readyPath", "initialPath", "environment"
  ]), "draft.plan");
  const framework = requiredString(planRaw.framework, "plan.framework", 80) as LaunchFramework;
  if (!FRAMEWORKS.has(framework)) {
    throw new HttpError(`Unsupported plan.framework: ${framework}`, 400, "INVALID_LAUNCH_FRAMEWORK");
  }
  const workingDirectory = requiredString(planRaw.workingDirectory ?? ".", "plan.workingDirectory", 500);
  let workingDirectoryPath: string;
  try {
    workingDirectoryPath = await resolveInsideReal(root, workingDirectory);
  } catch (error) {
    throw new HttpError(error instanceof Error ? error.message : String(error), 400, "UNSAFE_WORKING_DIRECTORY");
  }
  let workingStats: Stats;
  try {
    workingStats = await fs.stat(workingDirectoryPath);
  } catch {
    throw new HttpError(`Working directory does not exist inside the repository: ${workingDirectory}`, 400, "WORKING_DIRECTORY_NOT_FOUND");
  }
  if (!workingStats.isDirectory()) {
    throw new HttpError(`Working directory is not a directory: ${workingDirectory}`, 400, "INVALID_WORKING_DIRECTORY");
  }

  const url = requiredString(planRaw.url, "plan.url", 2000);
  const readyPath = requiredString(planRaw.readyPath ?? "/", "plan.readyPath", 2000);
  const initialPath = requiredString(planRaw.initialPath ?? "/", "plan.initialPath", 2000);
  validateTemplate(url, "plan.url");
  validateTemplate(readyPath, "plan.readyPath");
  validateTemplate(initialPath, "plan.initialPath");
  if (!isRelativeTargetPath(readyPath)) {
    throw new HttpError("plan.readyPath must remain relative to the local target URL.", 400, "UNSAFE_READY_PATH");
  }
  if (!isRelativeTargetPath(initialPath)) {
    throw new HttpError("plan.initialPath must remain relative to the local target URL.", 400, "UNSAFE_INITIAL_PATH");
  }

  const exampleUrl = materializeUrl(url);
  try {
    assertSafeTargetUrl(exampleUrl, {
      kind: "web",
      url,
      allowRemote: false
    });
  } catch (error) {
    throw new HttpError(error instanceof Error ? error.message : String(error), 400, "UNSAFE_TARGET_URL");
  }

  const startCommand = optionalString(planRaw.startCommand, "plan.startCommand", 4000);
  if (startCommand && /[\r\n]/.test(startCommand)) {
    throw new HttpError("plan.startCommand must be a single line.", 400, "INVALID_START_COMMAND");
  }
  if (startCommand) validateTemplate(startCommand, "plan.startCommand");

  const plan: LaunchPlan = {
    candidateId: optionalString(planRaw.candidateId, "plan.candidateId", 200),
    candidateFingerprint: optionalString(planRaw.candidateFingerprint, "plan.candidateFingerprint", 128),
    framework,
    workingDirectory,
    startCommand,
    url,
    readyPath,
    initialPath,
    environment: normalizeEnvironment(planRaw.environment)
  };

  return {
    root,
    name: requiredString(raw.name, "draft.name", 200),
    id: optionalString(raw.id, "draft.id", 200),
    description: optionalString(raw.description, "draft.description", 2000),
    plan
  };
}

function planFingerprint(draft: OnboardingProjectDraft): string {
  return fingerprint({
    root: draft.root,
    name: draft.name,
    id: draft.id,
    description: draft.description,
    plan: draft.plan
  });
}

function createInput(draft: OnboardingProjectDraft): CreateProjectInput {
  return {
    root: draft.root,
    name: draft.name,
    id: draft.id,
    description: draft.description,
    url: draft.plan.url,
    startCommand: draft.plan.startCommand,
    workingDirectory: draft.plan.workingDirectory,
    readyPath: draft.plan.readyPath,
    initialPath: draft.plan.initialPath,
    environment: draft.plan.environment
  };
}

function launchProject(draft: OnboardingProjectDraft): LoadedProject {
  return {
    root: draft.root,
    manifest: {
      version: 1,
      id: draft.id || "launch-test",
      name: draft.name,
      description: draft.description,
      repositoryRoot: ".",
      target: {
        kind: "web",
        startCommand: draft.plan.startCommand,
        workingDirectory: draft.plan.workingDirectory,
        url: draft.plan.url,
        readyPath: draft.plan.readyPath,
        healthTimeoutMs: 45000,
        shutdownGraceMs: 1500,
        reuseExisting: !draft.plan.startCommand,
        environment: draft.plan.environment,
        allowRemote: false
      }
    },
    scenes: [],
    shots: [],
    packs: []
  };
}

export class OnboardingService {
  constructor(
    private readonly workspace: WorkspaceRegistry,
    private readonly projects: ProjectStore
  ) {}

  async inspect(root: string): Promise<RepositoryInspection> {
    try {
      return await inspectRepository(root);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(error instanceof Error ? error.message : String(error), 400, "REPOSITORY_INSPECTION_FAILED");
    }
  }

  async preview(draftValue: unknown): Promise<ProjectConfigurationPreview> {
    const draft = await normalizeDraft(draftValue);
    const inspection = await this.inspect(draft.root);
    if (draft.plan.candidateId) {
      const candidate = inspection.candidates.find((item) => item.id === draft.plan.candidateId);
      if (!candidate || (draft.plan.candidateFingerprint && draft.plan.candidateFingerprint !== candidate.candidateFingerprint)) {
        throw new HttpError(
          "The selected launch candidate changed after inspection. Inspect and select the candidate again.",
          409,
          "LAUNCH_CANDIDATE_CHANGED"
        );
      }
      draft.plan.candidateFingerprint = candidate.candidateFingerprint;
    }
    const preview = await previewProjectConfiguration(createInput(draft));
    return {
      ...preview,
      draft,
      inspection,
      inspectionFingerprint: inspection.fingerprint,
      planFingerprint: planFingerprint(draft)
    };
  }

  async apply(request: ApplyOnboardingRequest): Promise<ApplyOnboardingResult> {
    const rawRequest = record(request, "request");
    assertAllowedKeys(rawRequest, new Set([
      "draft", "inspectionFingerprint", "planFingerprint", "expectedRevision", "trustConfirmed", "allowOverwrite"
    ]), "request");
    if (rawRequest.allowOverwrite === true) {
      throw new HttpError(
        "Guided onboarding never overwrites an existing .photoshoot directory.",
        409,
        "ONBOARDING_CONFLICT"
      );
    }
    const currentPreview = await this.preview(rawRequest.draft);
    const draft = currentPreview.draft;
    const currentInspection = currentPreview.inspection;
    this.authorize(request, draft, currentInspection, currentPreview);
    if (currentPreview.revision !== request.expectedRevision) {
      throw new HttpError(
        "Destination files changed after review. Generate and approve a new preview.",
        409,
        "DESTINATION_CHANGED"
      );
    }

    const applied = await applyProjectConfiguration(
      createInput(draft),
      request.expectedRevision,
      false
    );
    await this.workspace.register(draft.root);
    return {
      project: await this.projects.loadByRoot(draft.root),
      createdFiles: applied.files.filter((file) => file.status !== "identical").map((file) => file.path),
      unchangedFiles: applied.files.filter((file) => file.status === "identical").map((file) => file.path)
    };
  }

  async testLaunch(request: TestLaunchRequest): Promise<LaunchTestResult> {
    const startedAt = Date.now();
    const rawRequest = record(request, "request");
    assertAllowedKeys(rawRequest, new Set([
      "draft", "inspectionFingerprint", "planFingerprint", "trustConfirmed"
    ]), "request");
    const preview = await this.preview(rawRequest.draft);
    const draft = preview.draft;
    const inspection = preview.inspection;
    this.authorize(request, draft, inspection, preview);

    let target: Awaited<ReturnType<typeof startTarget>> | undefined;
    try {
      target = await startTarget(launchProject(draft));
      const readyUrl = new URL(draft.plan.readyPath || "/", target.url).toString();
      const response = await fetch(readyUrl, { signal: AbortSignal.timeout(3000) });
      if (response.status >= 500) throw new Error(`Readiness endpoint returned HTTP ${response.status}.`);
      return {
        passed: true,
        url: target.url,
        readyUrl,
        owned: target.owned,
        cleanup: target.owned ? "stopped" : "not-owned",
        durationMs: Date.now() - startedAt,
        logTail: target.logs.slice(-30)
      };
    } catch (error) {
      return {
        passed: false,
        url: target?.url ?? (error instanceof TargetLaunchError ? error.targetUrl : undefined),
        owned: Boolean(target?.owned || error instanceof TargetLaunchError),
        cleanup: target?.owned || error instanceof TargetLaunchError ? "stopped" : target ? "not-owned" : "not-started",
        durationMs: Date.now() - startedAt,
        logTail: target?.logs.slice(-30) ?? (error instanceof TargetLaunchError ? error.logs : []),
        error: error instanceof Error ? error.message : String(error)
      };
    } finally {
      await target?.stop();
    }
  }

  private authorize(
    request: { inspectionFingerprint: string; planFingerprint: string; trustConfirmed: boolean },
    draft: OnboardingProjectDraft,
    inspection: RepositoryInspection,
    preview: ProjectConfigurationPreview
  ): void {
    if (!request.trustConfirmed) {
      throw new HttpError(
        "Explicit trust confirmation is required before executing or writing the launch plan.",
        403,
        "TRUST_CONFIRMATION_REQUIRED"
      );
    }
    if (request.inspectionFingerprint !== inspection.fingerprint || preview.inspectionFingerprint !== inspection.fingerprint) {
      throw new HttpError(
        "Repository evidence changed after inspection. Inspect and review the launch plan again.",
        409,
        "REPOSITORY_CHANGED"
      );
    }
    const currentPlanFingerprint = planFingerprint(draft);
    if (request.planFingerprint !== currentPlanFingerprint || preview.planFingerprint !== currentPlanFingerprint) {
      throw new HttpError(
        "The launch plan changed after review. Preview and accept the exact plan again.",
        409,
        "ONBOARDING_PLAN_CHANGED"
      );
    }
  }
}
