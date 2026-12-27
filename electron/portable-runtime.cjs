const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
// Raw archive bytes are required: Electron's normal fs virtualizes app.asar.
let io;
try { io = require("original-fs"); } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; io = require("node:fs"); }
const fs = io.promises;
const RECEIPT = ".photoshoot-runtime-receipt.json";
const MAX_ENTRIES = 8192;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
async function hashFile(filename) {
  const hash = createHash("sha256");
  for await (const chunk of io.createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}
async function inventory(root) {
  const records = [], pending = [""]; let total = 0, count = 0;
  const rootInfo = await fs.lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("Unsafe Photoshoot runtime directory.");
  while (pending.length) {
    const relative = pending.pop();
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      const item = path.join(relative, entry.name);
      if (item === RECEIPT) continue;
      if (++count > MAX_ENTRIES) throw new Error("Portable runtime exceeds its entry budget.");
      const filename = path.join(root, item), stat = await fs.lstat(filename);
      if (stat.isSymbolicLink()) throw new Error("Portable runtime cannot contain symbolic links.");
      if (stat.isDirectory()) { pending.push(item); continue; }
      if (!stat.isFile()) throw new Error("Portable runtime contains a non-file entry.");
      total += stat.size;
      if (total > MAX_BYTES) throw new Error("Portable runtime exceeds its byte budget.");
      records.push({ path: item.split(path.sep).join("/"), bytes: stat.size, sha256: await hashFile(filename) });
    }
  }
  return records.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
async function safeDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe Photoshoot runtime-cache directory.");
}
async function verify(directory, files, runtimeId) {
  try {
    const stat = await fs.lstat(path.join(directory, RECEIPT));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error("Unsafe portable runtime receipt.");
    const receipt = JSON.parse(await fs.readFile(path.join(directory, RECEIPT), "utf8"));
    if (receipt.schemaVersion !== 1 || receipt.runtimeId !== runtimeId || JSON.stringify(receipt.files) !== JSON.stringify(files)) throw new Error("Portable runtime receipt changed.");
    if (JSON.stringify(await inventory(directory)) !== JSON.stringify(files)) throw new Error("Cached portable runtime bytes changed.");
  } catch (error) {
    // Absence inside an existing cache is corruption, not permission to recreate it.
    throw new Error("Cached portable runtime verification failed; do not execute or repair it silently.", { cause: error });
  }
}
/** Cache only the exact Photoshoot distribution; never edit registry, PATH,
 * consumer files, or global commands. The service outlives NSIS extraction. */
async function stagePortableRuntime({ sourceDirectory, home }) {
  const source = path.resolve(sourceDirectory), cache = path.join(path.resolve(home), "portable-runtimes");
  const inside = path.relative(source, cache);
  if (!inside || (!inside.startsWith(".." + path.sep) && inside !== ".." && !path.isAbsolute(inside))) throw new Error("Runtime home must be outside the portable distribution.");
  await safeDirectory(path.resolve(home)); await safeDirectory(cache);
  const files = await inventory(source);
  if (!files.some(file => file.path === "Repo Photoshoot.exe") || !files.some(file => file.path === "resources/app.asar")) throw new Error("Expected the complete packaged Photoshoot distribution.");
  const runtimeId = createHash("sha256").update(JSON.stringify({ schemaVersion: 1, files })).digest("hex");
  const destination = path.join(cache, runtimeId);
  let existing;
  try { existing = await fs.lstat(destination); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (existing) { await verify(destination, files, runtimeId); return { directory: destination, runtimeId }; }
  const staging = path.join(cache, ".staging-" + randomUUID());
  await fs.mkdir(staging, { mode: 0o700 });
  try {
    for (const file of files) {
      const output = path.join(staging, file.path);
      await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
      await fs.copyFile(path.join(source, file.path), output, io.constants.COPYFILE_EXCL);
    }
    if (JSON.stringify(await inventory(staging)) !== JSON.stringify(files)) throw new Error("Distribution changed while staging its runtime.");
    await fs.writeFile(path.join(staging, RECEIPT), JSON.stringify({ schemaVersion: 1, runtimeId, files }), { flag: "wx", mode: 0o600 });
    try { await fs.rename(staging, destination); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      await verify(destination, files, runtimeId);
    }
    await verify(destination, files, runtimeId);
    return { directory: destination, runtimeId };
  } finally {
    // Delete only our generated staging path. Retain published caches and data.
    await fs.rm(staging, { recursive: true, force: true });
  }
}
module.exports = { stagePortableRuntime };
