import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LoadedProject, PackManifest, SceneManifest, ShotManifest, Viewport } from "../shared/types.js";
import type { PackOptions, RecordedStep, RecordingFile, RecordingSavePreview, ShotCheckpoint } from "../shared/recording.js";
import { packManifestSchema, sceneManifestSchema, shotManifestSchema } from "../shared/schema.js";
import { resolveInsideReal } from "./contained-path.js";
import { fingerprint } from "./fingerprint.js";
import { HttpError } from "./errors.js";

export async function configurationFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const folder of ["", "scenes", "shots", "packs"]) {
    const relative = `.photoshoot${folder ? `/${folder}` : ""}`;
    const directory = await resolveInsideReal(root, relative);
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT" && folder) return [];
      throw error;
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.name.endsWith(".json")) continue;
      const file = `${relative}/${entry.name}`;
      const filename = await resolveInsideReal(root, file);
      if (!(await fs.stat(filename)).isFile()) throw new HttpError("Configuration must contain regular JSON files.", 409, "CONFIGURATION_CHANGED");
      const text = await fs.readFile(filename, "utf8");
      if (text.length > 512_000 || files.size >= 200) throw new HttpError("Recorder configuration limit exceeded.", 400, "RECORDING_LIMIT");
      files.set(file, text);
    }
  }
  return files;
}
export function fileRevision(files: Map<string, string>): string { return fingerprint([...files]); }

export function checkpointPrefix(scene: SceneManifest, steps: RecordedStep[], through: number): string {
  return fingerprint({ ...scene, steps: steps.slice(0, through).map(item => item.step) });
}

export function buildRecorderPack(project: LoadedProject, scene: SceneManifest, steps: RecordedStep[], checkpoints: ShotCheckpoint[], options?: PackOptions, viewport?: Viewport): Array<{ path: string; value: SceneManifest | ShotManifest | PackManifest }> {
  const files: Array<{ path: string; value: SceneManifest | ShotManifest | PackManifest }> = [
    { path: `.photoshoot/scenes/${scene.id}.json`, value: { ...scene, steps: steps.map(item => item.step) } }
  ];
  if (!options) return files;
  packManifestSchema.parse({ version: 1, id: options.id, name: options.name, shotIds: ["placeholder"] });
  if (!checkpoints.length || checkpoints.some(checkpoint => !checkpoint.valid)) throw new HttpError("Mark or refresh every shot checkpoint after editing its prefix.", 409, "STALE_CHECKPOINT");
  if (options.includeMobile && steps.slice(0, checkpoints.at(-1)!.through).some(entry => entry.step.action === "clickPoint")) throw new HttpError("Point fallbacks need a separate recording at the mobile viewport. Disable the mobile variant or use semantic selectors.", 409, "MOBILE_POINT_REVIEW_REQUIRED");
  const template = project.shots.find(shot => shot.sceneId === scene.id) ?? project.shots[0];
  if (!template) throw new HttpError("A project shot is required as the pack template.", 400, "SHOT_REQUIRED");
  const shotIds: string[] = [];
  const sharedScenes = new Map<string, string>();
  for (const checkpoint of checkpoints) {
    const id = `${options.id}-${checkpoint.id}`;
    const existingScene = sharedScenes.get(checkpoint.prefix);
    const sceneId = existingScene ?? id;
    if (!existingScene) {
      sharedScenes.set(checkpoint.prefix, sceneId);
      files.push({ path: `.photoshoot/scenes/${sceneId}.json`, value: { ...scene, id: sceneId, name: checkpoint.name, steps: steps.slice(0, checkpoint.through).map(item => item.step) } });
    }
    const shot: ShotManifest = { ...structuredClone(template), id, name: checkpoint.name, sceneId, viewport: structuredClone(viewport ?? template.viewport), frame: { kind: "viewport" }, output: { filename: `${id}.png`, approvedDirectory: template.output.approvedDirectory } };
    files.push({ path: `.photoshoot/shots/${id}.json`, value: shot });
    shotIds.push(id);
    if (options.includeMobile && checkpoint === checkpoints.at(-1)) {
      const mobile = { ...structuredClone(shot), id: `${id}-mobile`, name: `${checkpoint.name} · Mobile`, viewport: { width: 390, height: 844, deviceScaleFactor: 1 }, composition: { ...shot.composition, width: 550, height: 1040, padding: 40 }, output: { ...shot.output, filename: `${id}-mobile.png` } };
      files.push({ path: `.photoshoot/shots/${mobile.id}.json`, value: mobile });
      shotIds.push(mobile.id);
    }
  }
  files.push({ path: `.photoshoot/packs/${options.id}.json`, value: { version: 1, id: options.id, name: options.name, shotIds } });
  return files;
}

export function validateRecordingFiles(project: LoadedProject, files: RecordingFile[]): void {
  if (!files.length || files.length > 80 || new Set(files.map(file => file.path)).size !== files.length) throw new HttpError("Invalid recorder file proposal.", 400, "INVALID_SAVE");
  const scenes = new Map(project.scenes.map(scene => [scene.id, scene]));
  const shots = new Map(project.shots.map(shot => [shot.id, shot]));
  const packs = new Map(project.packs.map(pack => [pack.id, pack]));
  for (const file of files) {
    const match = /^\.photoshoot\/(scenes|shots|packs)\/([a-z0-9][a-z0-9-]*)\.json$/.exec(file.path);
    if (!match || file.proposed.length > 512_000) throw new HttpError("Only bounded scene, shot, and pack files can be saved.", 400, "INVALID_SAVE_PATH");
    const schemas = { scenes: sceneManifestSchema, shots: shotManifestSchema, packs: packManifestSchema };
    const kind = match[1] as keyof typeof schemas;
    const value = schemas[kind].parse(JSON.parse(file.proposed));
    if (value.id !== match[2]) throw new HttpError("Manifest ID must match its filename.", 400, "INVALID_SAVE_ID");
    if (kind === "scenes") scenes.set(value.id, value as SceneManifest);
    if (kind === "shots") shots.set(value.id, value as ShotManifest);
    if (kind === "packs") packs.set(value.id, value as PackManifest);
  }
  for (const shot of shots.values()) if (!scenes.has(shot.sceneId)) throw new HttpError("Shot references a missing scene.", 400, "INVALID_SAVE_REFERENCE");
  for (const pack of packs.values()) for (const id of pack.shotIds) if (!shots.has(id)) throw new HttpError("Pack references a missing shot.", 400, "INVALID_SAVE_REFERENCE");
}

export async function applyRecordingFiles(root: string, preview: RecordingSavePreview): Promise<void> {
  const lockPath = await resolveInsideReal(root, ".photoshoot/.recorder-write.lock");
  const lock = await fs.open(lockPath, "wx").catch(() => { throw new HttpError("Another recorder save is in progress.", 409, "SAVE_BUSY"); });
  const written: RecordingFile[] = [];
  try {
    if (fileRevision(await configurationFiles(root)) !== preview.fileRevision) throw new HttpError("Configuration changed after review. Preview the files again.", 409, "CONFIGURATION_CHANGED");
    // References are published after their scenes and shots. Existing files use
    // atomic replacement; new files use exclusive creation. Never delete a file
    // to work around a Windows rename failure.
    for (const file of [...preview.files].sort((a, b) => {
      const order = (p: string) => p.includes("/scenes/") ? 0 : p.includes("/shots/") ? 1 : 2;
      return order(a.path) - order(b.path);
    })) {
      if (file.current === file.proposed) continue;
      const filename = await resolveInsideReal(root, file.path);
      await fs.mkdir(path.dirname(filename), { recursive: true });
      const current = await fs.readFile(filename, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
      if (current !== file.current) throw new HttpError("A destination changed during save.", 409, "CONFIGURATION_CHANGED");
      if (current === null) await fs.writeFile(filename, file.proposed, { flag: "wx" });
      else {
        const temporary = `${filename}.${randomUUID()}.tmp`;
        try { await fs.writeFile(temporary, file.proposed, { flag: "wx" }); await fs.rename(temporary, filename); }
        finally { await fs.rm(temporary, { force: true }); }
      }
      written.push(file);
    }
  } catch (error) {
    for (const file of written.reverse()) {
      const filename = await resolveInsideReal(root, file.path);
      if (await fs.readFile(filename, "utf8").catch(() => null) !== file.proposed) continue;
      if (file.current === null) await fs.unlink(filename);
      else await fs.writeFile(filename, file.current);
    }
    throw error;
  } finally { await lock.close(); await fs.unlink(lockPath); }
}
