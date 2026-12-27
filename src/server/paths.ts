import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

export interface AppPaths {
  home: string;
  workspaceFile: string;
  runsDirectory: string;
}

export function getAppPaths(): AppPaths {
  const home = path.resolve(process.env.PHOTOSHOOT_HOME || path.join(os.homedir(), ".repo-photoshoot"));
  return {
    home,
    workspaceFile: path.join(home, "workspace.json"),
    runsDirectory: path.resolve(process.env.PHOTOSHOOT_RUNS_DIR || path.join(home, "runs"))
  };
}

export async function ensureAppPaths(paths = getAppPaths()): Promise<AppPaths> {
  await fs.mkdir(paths.home, { recursive: true });
  await fs.mkdir(paths.runsDirectory, { recursive: true });
  return paths;
}
