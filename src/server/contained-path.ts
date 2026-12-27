import fs from "node:fs/promises";
import path from "node:path";
import { resolveInside } from "../shared/security.js";

/** Resolve the destination (or nearest existing ancestor for writes) through
 * symlinks, junctions and reparse points. This is a point-in-time boundary, not
 * protection against a concurrent OS user replacing directories after a check. */
export async function resolveInsideReal(root: string, relative: string): Promise<string> {
  const lexicalRoot = path.resolve(root);
  const candidate = resolveInside(lexicalRoot, relative);
  const parts = path.relative(lexicalRoot, candidate).split(path.sep).filter(Boolean);
  if (process.platform === "win32" && parts.some(part => /[<>:"|?*\x00-\x1f]/.test(part) || /[ .]$/.test(part))) {
    throw new Error(`Unsafe Windows path: ${relative}`);
  }
  const realRoot = await fs.realpath(lexicalRoot);
  const missing: string[] = [];
  let current = candidate;
  while (true) {
    try {
      const actual = await fs.realpath(current);
      resolveInside(realRoot, actual);
      return resolveInside(realRoot, path.join(actual, ...missing));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const entry = await fs.lstat(current).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code !== "ENOENT") throw failure;
        return undefined;
      });
      if (entry?.isSymbolicLink()) throw new Error(`Path escapes containment through a dangling link: ${relative}`);
      missing.unshift(path.basename(current));
      const parent = path.dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}
