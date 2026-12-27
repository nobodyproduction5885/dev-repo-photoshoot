import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function readGitCommit(root: string): Promise<string | undefined> {
  try {
    const result = await execFileAsync("git", ["-C", root, "rev-parse", "HEAD"], {
      timeout: 5000,
      windowsHide: true
    });
    return result.stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}
