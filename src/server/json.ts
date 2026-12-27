import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function readJson<T>(filename: string): Promise<T> {
  const text = await fs.readFile(filename, "utf8");
  return JSON.parse(text) as T;
}

export async function writeJson(filename: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    await fs.rename(temporary, filename);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (process.platform === "win32" && ["EEXIST", "EPERM", "EACCES"].includes(code)) {
      try {
        await fs.rm(filename, { force: true });
        await fs.rename(temporary, filename);
        return;
      } catch (replacementError) {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
        throw replacementError;
      }
    }
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function pathExists(filename: string): Promise<boolean> {
  try {
    await fs.access(filename);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonDirectory<T>(directory: string): Promise<T[]> {
  if (!(await pathExists(directory))) return [];
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const filenames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(directory, entry.name))
    .sort();
  return Promise.all(filenames.map((filename) => readJson<T>(filename)));
}
