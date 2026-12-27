import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";

const root = path.resolve(process.cwd());
const output = path.resolve(process.argv[2] || path.join(root, "..", "dev-repo-photoshoot.zip"));
const excludes = new Set([
  "node_modules",
  ".git",
  "release",
  "coverage",
  ".vite",
  ".photoshoot-runs",
  ".validation",
  ".demo-runtime"
]);

async function copyTree(source, destination, relative = "") {
  await fs.mkdir(destination, { recursive: true });
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (excludes.has(entry.name)) continue;
    if (entry.name.endsWith(".log")) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(sourcePath, destinationPath, path.join(relative, entry.name));
    else if (entry.isFile()) await fs.copyFile(sourcePath, destinationPath);
  }
}

const stagingParent = await fs.mkdtemp(path.join(path.dirname(output), ".repo-photoshoot-package-"));
const stagedRoot = path.join(stagingParent, "dev-repo-photoshoot");
await copyTree(root, stagedRoot);

await fs.rm(output, { force: true });

if (process.platform === "win32") {
  const command = `Compress-Archive -Path '${stagedRoot.replaceAll("'", "''")}' -DestinationPath '${output.replaceAll("'", "''")}' -Force`;
  await new Promise((resolve, reject) => {
    const child = spawn("powershell", ["-NoProfile", "-Command", command], { stdio: "inherit" });
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`Compress-Archive exited ${code}`)));
    child.on("error", reject);
  });
} else {
  await new Promise((resolve, reject) => {
    const child = spawn("zip", ["-q", "-r", output, "dev-repo-photoshoot"], {
      cwd: stagingParent,
      stdio: "inherit"
    });
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`zip exited ${code}`)));
    child.on("error", reject);
  });
}

await fs.rm(stagingParent, { recursive: true, force: true });
process.stdout.write(`${output}\n`);
