import path from "node:path";
import fs from "node:fs/promises";
import type {
  LoadedProject,
  PackManifest,
  ProjectManifest,
  ProjectSummary,
  SceneManifest,
  ShotManifest
} from "../shared/types.js";
import {
  packManifestSchema,
  projectManifestSchema,
  sceneManifestSchema,
  shotManifestSchema
} from "../shared/schema.js";
import { readJson, readJsonDirectory, writeJson } from "./json.js";
import { resolveInsideReal } from "./contained-path.js";
import { WorkspaceRegistry } from "./workspace.js";
import type { RunStore } from "./run-store.js";

export class ProjectStore {
  constructor(
    private readonly workspace: WorkspaceRegistry,
    private readonly runs?: RunStore
  ) {}

  async loadByRoot(rootValue: string): Promise<LoadedProject> {
    const root = await fs.realpath(path.resolve(rootValue));
    const rawManifest = await readJson<unknown>(await resolveInsideReal(root, ".photoshoot/project.json"));
    const manifest = projectManifestSchema.parse(rawManifest) as ProjectManifest;
    const scenes = (await readJsonDirectory<unknown>(await resolveInsideReal(root, ".photoshoot/scenes")))
      .map((value) => sceneManifestSchema.parse(value) as SceneManifest);
    const shots = (await readJsonDirectory<unknown>(await resolveInsideReal(root, ".photoshoot/shots")))
      .map((value) => shotManifestSchema.parse(value) as ShotManifest);
    const packs = (await readJsonDirectory<unknown>(await resolveInsideReal(root, ".photoshoot/packs")))
      .map((value) => packManifestSchema.parse(value) as PackManifest);

    const sceneIds = new Set(scenes.map((scene) => scene.id));
    for (const shot of shots) {
      if (!sceneIds.has(shot.sceneId)) {
        throw new Error(`Shot '${shot.id}' references missing scene '${shot.sceneId}'.`);
      }
    }
    const shotIds = new Set(shots.map((shot) => shot.id));
    for (const pack of packs) {
      for (const shotId of pack.shotIds) {
        if (!shotIds.has(shotId)) {
          throw new Error(`Pack '${pack.id}' references missing shot '${shotId}'.`);
        }
      }
    }

    return { manifest, scenes, shots, packs, root };
  }

  async list(): Promise<LoadedProject[]> {
    const roots = await this.workspace.listRoots();
    const loaded = await Promise.allSettled(roots.map((root) => this.loadByRoot(root)));
    return loaded
      .filter((result): result is PromiseFulfilledResult<LoadedProject> => result.status === "fulfilled")
      .map((result) => result.value)
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  async get(projectId: string): Promise<LoadedProject> {
    const projects = await this.list();
    const project = projects.find((candidate) => candidate.manifest.id === projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    return project;
  }

  async summaries(): Promise<ProjectSummary[]> {
    const projects = await this.list();
    return Promise.all(projects.map(async (project) => {
      const latest = this.runs ? await this.runs.latestForProject(project.manifest.id) : undefined;
      return {
        id: project.manifest.id,
        name: project.manifest.name,
        description: project.manifest.description,
        root: project.root,
        shotCount: project.shots.length,
        packCount: project.packs.length,
        lastRunAt: latest?.startedAt,
        status: !latest
          ? "never-run"
          : latest.status === "failed"
            ? "failed"
            : latest.status === "changed"
              ? "changed"
              : "ready"
      };
    }));
  }

  async saveShot(projectId: string, shotValue: unknown): Promise<ShotManifest> {
    const project = await this.get(projectId);
    const shot = shotManifestSchema.parse(shotValue) as ShotManifest;
    if (!project.scenes.some((scene) => scene.id === shot.sceneId)) {
      throw new Error(`Unknown scene '${shot.sceneId}' for project '${projectId}'.`);
    }
    const filename = await resolveInsideReal(project.root, path.join(".photoshoot", "shots", `${shot.id}.json`));
    await writeJson(filename, shot);
    return shot;
  }

  async saveScene(projectId: string, sceneValue: unknown): Promise<SceneManifest> {
    const project = await this.get(projectId);
    const scene = sceneManifestSchema.parse(sceneValue) as SceneManifest;
    const filename = await resolveInsideReal(project.root, path.join(".photoshoot", "scenes", `${scene.id}.json`));
    await writeJson(filename, scene);
    return scene;
  }

  async savePack(projectId: string, packValue: unknown): Promise<PackManifest> {
    const project = await this.get(projectId);
    const pack = packManifestSchema.parse(packValue) as PackManifest;
    const shotIds = new Set(project.shots.map((shot) => shot.id));
    for (const id of pack.shotIds) {
      if (!shotIds.has(id)) throw new Error(`Pack references unknown shot '${id}'.`);
    }
    const filename = await resolveInsideReal(project.root, path.join(".photoshoot", "packs", `${pack.id}.json`));
    await writeJson(filename, pack);
    return pack;
  }

  async removeShot(projectId: string, shotId: string): Promise<void> {
    const project = await this.get(projectId);
    if (project.packs.some((pack) => pack.shotIds.includes(shotId))) {
      throw new Error(`Shot '${shotId}' is still referenced by a pack.`);
    }
    await fs.rm(await resolveInsideReal(project.root, path.join(".photoshoot", "shots", `${shotId}.json`)));
  }
}
