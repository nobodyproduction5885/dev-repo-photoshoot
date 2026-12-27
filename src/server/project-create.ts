import path from "node:path";
import { resolveInsideReal } from "./contained-path.js";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import type {
  PackManifest,
  ProjectManifest,
  SceneManifest,
  ShotManifest
} from "../shared/types.js";
import type { ProjectConfigurationFilePreview } from "../shared/onboarding.js";
import {
  packManifestSchema,
  projectManifestSchema,
  sceneManifestSchema,
  shotManifestSchema
} from "../shared/schema.js";
import { sanitizeId } from "../shared/security.js";
import { pathExists, writeJson } from "./json.js";

export interface CreateProjectInput {
  root: string;
  name: string;
  id?: string;
  description?: string;
  url: string;
  startCommand?: string;
  workingDirectory?: string;
  readyPath?: string;
  initialPath?: string;
  environment?: Record<string, string>;
}

export interface ProjectConfigurationBundle {
  manifest: ProjectManifest;
  scenes: SceneManifest[];
  shots: ShotManifest[];
  packs: PackManifest[];
}

export interface ProjectConfigurationPreviewCore extends ProjectConfigurationBundle {
  root: string;
  revision: string;
  safeToApply: boolean;
  conflicts: string[];
  files: ProjectConfigurationFilePreview[];
}

export class ProjectConfigurationConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "ONBOARDING_CONFLICT";
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function projectFiles(bundle: ProjectConfigurationBundle): Array<{ path: string; value: unknown }> {
  return [
    { path: ".photoshoot/project.json", value: bundle.manifest },
    ...bundle.scenes.map((scene) => ({ path: `.photoshoot/scenes/${scene.id}.json`, value: scene })),
    ...bundle.shots.map((shot) => ({ path: `.photoshoot/shots/${shot.id}.json`, value: shot })),
    ...bundle.packs.map((pack) => ({ path: `.photoshoot/packs/${pack.id}.json`, value: pack }))
  ];
}

export function buildProjectConfiguration(input: CreateProjectInput): ProjectConfigurationBundle {
  const id = sanitizeId(input.id || input.name);
  const manifest = projectManifestSchema.parse({
    version: 1,
    id,
    name: input.name,
    description: input.description || "Application screenshot project",
    repositoryRoot: ".",
    target: {
      kind: "web",
      url: input.url,
      startCommand: input.startCommand || undefined,
      workingDirectory: input.workingDirectory || ".",
      readyPath: input.readyPath || "/",
      healthTimeoutMs: 45000,
      shutdownGraceMs: 1500,
      reuseExisting: Boolean(!input.startCommand),
      environment: input.environment && Object.keys(input.environment).length ? input.environment : undefined,
      allowRemote: false
    },
    defaults: {
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      colorScheme: "dark",
      locale: "en-US",
      timezoneId: "America/Chicago"
    }
  }) as ProjectManifest;

  const scene = sceneManifestSchema.parse({
    version: 1,
    id: "main-view",
    name: "Main view",
    description: "The initial deterministic application state.",
    path: input.initialPath || "/",
    steps: [],
    colorScheme: "dark",
    reducedMotion: true
  }) as SceneManifest;

  const shot = shotManifestSchema.parse({
    version: 1,
    id: "hero",
    name: "Application hero",
    description: "Primary repository and release image.",
    sceneId: scene.id,
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    frame: {
      kind: "normalized",
      rect: { x: 0.03, y: 0.04, width: 0.94, height: 0.9 },
      aspectRatio: "16:9"
    },
    composition: {
      width: 1600,
      height: 900,
      background: "#10151d",
      padding: 76,
      radius: 18,
      shadow: true,
      browserFrame: true,
      title: input.name,
      subtitle: "Captured deterministically with Repo Photoshoot"
    },
    validation: {
      forbiddenText: ["Loading…", "Unhandled exception"],
      noHorizontalOverflow: true,
      failOnConsoleError: true,
      stableForMs: 600
    },
    output: {
      filename: "hero.png",
      approvedDirectory: "docs/assets/photoshoot"
    },
    tags: ["readme", "release"]
  }) as ShotManifest;

  const pack = packManifestSchema.parse({
    version: 1,
    id: "release",
    name: "Release pack",
    description: "The standard repository release screenshot set.",
    shotIds: [shot.id]
  }) as PackManifest;

  return { manifest, scenes: [scene], shots: [shot], packs: [pack] };
}

export async function previewProjectConfiguration(input: CreateProjectInput): Promise<ProjectConfigurationPreviewCore> {
  const root = await fs.realpath(path.resolve(input.root));
  const rootStats = await fs.stat(root).catch(() => undefined);
  if (!rootStats?.isDirectory()) throw new Error(`Repository root is not a directory: ${root}`);
  const bundle = buildProjectConfiguration(input);
  const files: ProjectConfigurationFilePreview[] = [];
  const configurationRoot = await resolveInsideReal(root, ".photoshoot");
  const configurationExists = await pathExists(configurationRoot);

  for (const file of projectFiles(bundle)) {
    const filename = await resolveInsideReal(root, file.path);
    const nextText = jsonText(file.value);
    const nextDigest = digest(nextText);
    let currentDigest: string | undefined;
    let currentValue: unknown;
    if (await pathExists(filename)) {
      const currentText = await fs.readFile(filename, "utf8");
      currentDigest = digest(currentText);
      try {
        currentValue = JSON.parse(currentText) as unknown;
      } catch {
        currentValue = currentText;
      }
    }
    files.push({
      path: file.path,
      status: currentDigest === undefined ? "create" : currentDigest === nextDigest ? "identical" : "conflict",
      currentDigest,
      currentValue,
      nextDigest,
      value: file.value
    });
  }

  const conflicts = configurationExists
    ? [".photoshoot"]
    : files.filter((file) => file.status === "conflict").map((file) => file.path);
  const revision = digest(JSON.stringify({
    root,
    files: files.map((file) => ({
      path: file.path,
      status: file.status,
      currentDigest: file.currentDigest,
      nextDigest: file.nextDigest
    }))
  }));

  return {
    root,
    ...bundle,
    revision,
    safeToApply: !configurationExists && conflicts.length === 0,
    conflicts,
    files
  };
}

export async function applyProjectConfiguration(
  input: CreateProjectInput,
  expectedRevision: string,
  allowOverwrite = false
): Promise<ProjectConfigurationPreviewCore> {
  if (allowOverwrite) {
    throw new ProjectConfigurationConflictError(
      "Guided onboarding never overwrites an existing .photoshoot directory. Review or register the existing configuration instead."
    );
  }
  const preview = await previewProjectConfiguration(input);
  if (preview.revision !== expectedRevision) {
    throw new ProjectConfigurationConflictError(
      "Repository configuration changed after preview. Inspect and review the file plan again before writing."
    );
  }
  if (!preview.safeToApply || preview.conflicts.length) {
    throw new ProjectConfigurationConflictError(
      "An existing .photoshoot directory is always a conflict. Review or register the existing configuration instead."
    );
  }

  const destination = await resolveInsideReal(preview.root, ".photoshoot");
  const stage = await fs.mkdtemp(path.join(preview.root, ".photoshoot-stage-"));
  let committed = false;
  try {
    await resolveInsideReal(preview.root, path.relative(preview.root, stage));
    for (const file of preview.files) {
      const relative = file.path.replace(/^\.photoshoot[\\/]/, "");
      await writeJson(await resolveInsideReal(preview.root, path.relative(preview.root, path.join(stage, relative))), file.value);
    }
    if (await pathExists(destination)) {
      throw new ProjectConfigurationConflictError(
        "A .photoshoot directory appeared after preview. Inspect and review the repository again before writing."
      );
    }
    await resolveInsideReal(preview.root, path.relative(preview.root, stage));
    await resolveInsideReal(preview.root, ".photoshoot");
    await fs.rename(stage, destination);
    committed = true;
  } catch (error) {
    if (!(error instanceof ProjectConfigurationConflictError) && await pathExists(destination)) {
      throw new ProjectConfigurationConflictError(
        "A .photoshoot directory appeared before the atomic rename and was preserved."
      );
    }
    throw error;
  } finally {
    if (!committed) await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
  return preview;
}

export async function createProjectConfiguration(input: CreateProjectInput): Promise<ProjectManifest> {
  const preview = await previewProjectConfiguration(input);
  const applied = await applyProjectConfiguration(input, preview.revision, false);
  return applied.manifest;
}
