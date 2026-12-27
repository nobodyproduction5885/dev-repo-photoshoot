import fs from "node:fs/promises";
import path from "node:path";

for (const name of ["dist", "dist-node", "coverage", "release"]) {
  await fs.rm(path.resolve(name), { recursive: true, force: true });
}
process.stdout.write("Removed generated build directories.\n");
