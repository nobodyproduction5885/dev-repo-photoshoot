import path from "node:path";
import { ensureAppPaths, getAppPaths, type AppPaths } from "./paths.js";
import { pathExists, readJson, writeJson } from "./json.js";

interface WorkspaceFile { version: 1; projects: string[]; selectedProjectId?: string; }
const EMPTY_WORKSPACE: WorkspaceFile = { version: 1, projects: [] };
const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);

/** The shared authority's single workspace writer. All read/modify/write
 * operations are serialized so independent clients cannot lose registrations. */
export class WorkspaceRegistry {
  private fileReady?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  constructor(public readonly paths: AppPaths = getAppPaths()) {}

  async initialize(): Promise<void> {
    await this.initializeFileOnly();
    const bundledRoot = path.resolve(process.env.PHOTOSHOOT_APP_ROOT || process.cwd());
    const demo = path.resolve(process.env.PHOTOSHOOT_DEMO_ROOT || path.join(bundledRoot, "examples", "demo-repo"));
    if (process.env.PHOTOSHOOT_DISABLE_DEMO !== "1" && await pathExists(path.join(demo, ".photoshoot", "project.json"))) await this.register(demo);
  }
  async read(): Promise<WorkspaceFile> {
    await this.initializeFileOnly(); await this.writes;
    return this.readDirect();
  }
  async listRoots(): Promise<string[]> { return (await this.read()).projects; }

  private mutate<T>(action: (workspace: WorkspaceFile) => Promise<T>): Promise<T> {
    const operation = this.writes.then(async () => { await this.initializeFileOnly(); return action(await this.readDirect()); });
    // A failed write is reported to its caller but does not poison later requests.
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }
  register(projectRoot: string): Promise<WorkspaceFile> {
    return this.mutate(async workspace => {
      const root = path.resolve(projectRoot);
      if (!(await pathExists(path.join(root, ".photoshoot", "project.json")))) throw new Error(`No .photoshoot/project.json found under ${root}`);
      if (!workspace.projects.some(value => key(value) === key(root))) {
        workspace.projects.push(root); await writeJson(this.paths.workspaceFile, workspace);
      }
      return workspace;
    });
  }
  unregister(projectRoot: string): Promise<WorkspaceFile> {
    return this.mutate(async workspace => {
      workspace.projects = workspace.projects.filter(item => key(item) !== key(projectRoot));
      await writeJson(this.paths.workspaceFile, workspace); return workspace;
    });
  }
  async setSelected(projectId: string): Promise<void> {
    await this.mutate(async workspace => { workspace.selectedProjectId = projectId; await writeJson(this.paths.workspaceFile, workspace); });
  }
  private initializeFileOnly(): Promise<void> {
    this.fileReady ??= (async () => {
      await ensureAppPaths(this.paths);
      if (!(await pathExists(this.paths.workspaceFile))) await writeJson(this.paths.workspaceFile, EMPTY_WORKSPACE);
    })().catch(error => { this.fileReady = undefined; throw error; });
    return this.fileReady;
  }
  private async readDirect(): Promise<WorkspaceFile> {
    const value = await readJson<WorkspaceFile>(this.paths.workspaceFile);
    if (value.version !== 1 || !Array.isArray(value.projects) || value.projects.some(item => typeof item !== "string")) throw new Error("Invalid workspace registry; preserve it for explicit recovery.");
    const unique = new Map<string, string>();
    for (const item of value.projects) unique.set(key(item), path.resolve(item));
    return { version: 1, projects: [...unique.values()], selectedProjectId: value.selectedProjectId };
  }
}
