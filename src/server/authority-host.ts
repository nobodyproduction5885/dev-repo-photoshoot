import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { getAppPaths } from "./paths.js";
import type { AuthorityEndpoint } from "../client/authority.js";

/** An exclusive local-user runtime lease. Stale leases require explicit recovery. */
export async function acquireAuthority() {
  const home = getAppPaths().home;
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const instanceId = randomUUID(), startedAt = new Date().toISOString(), token = randomBytes(32).toString("hex");
  const lockPath = path.join(home, "authority.lock.json");
  const descriptor = path.join(home, "authority.json");
  const handle = await fs.open(lockPath, "wx", 0o600).catch(() => {
    throw new Error("AUTHORITY_LOCKED: another service owns this runtime home, or its stale lease needs explicit recovery.");
  });
  await handle.writeFile(JSON.stringify({ instanceId, pid: process.pid, startedAt }));
  let published = false;
  return {
    instanceId, startedAt, token,
    async publish(port: number): Promise<AuthorityEndpoint> {
      const value: AuthorityEndpoint = { schemaVersion: 1, kind: "repo-photoshoot.authority", instanceId, startedAt, pid: process.pid, origin: `http://127.0.0.1:${port}`, token };
      // Do not overwrite a descriptor left by another authority without review.
      await fs.writeFile(descriptor, JSON.stringify(value), { flag: "wx", mode: 0o600 });
      published = true; return value;
    },
    async release() {
      if (published) {
        const current = JSON.parse(await fs.readFile(descriptor, "utf8"));
        if (current.instanceId !== instanceId) throw new Error("Authority ownership changed during shutdown.");
        await fs.unlink(descriptor);
      }
      await handle.close();
      const owner = JSON.parse(await fs.readFile(lockPath, "utf8"));
      if (owner.instanceId !== instanceId) throw new Error("Authority lease changed during shutdown.");
      await fs.unlink(lockPath);
    }
  };
}

export async function recoverAuthority(expectedInstance: string) {
  if (!/^[0-9a-f-]{36}$/.test(expectedInstance)) throw new Error("Exact stale instance UUID required.");
  const home = getAppPaths().home, lock = path.join(home, "authority.lock.json"), file = path.join(home, "authority.json");
  const stat = await fs.lstat(lock);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) throw new Error("Unsafe lease.");
  const text = await fs.readFile(lock, "utf8"), owner = JSON.parse(text);
  if (owner.instanceId !== expectedInstance || !Number.isInteger(owner.pid) || owner.pid <= 0) throw new Error("Lease review mismatch.");
  try { process.kill(owner.pid, 0); throw new Error("Authority owner may still be running; refusing recovery."); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
  try {
    const endpoint = JSON.parse(await fs.readFile(file, "utf8"));
    if (endpoint.instanceId !== expectedInstance) throw new Error("Descriptor review mismatch.");
    await fs.unlink(file);
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (await fs.readFile(lock, "utf8") !== text) throw new Error("Lease changed; recovery refused.");
  await fs.unlink(lock);
  return { recovered: true, instanceId: expectedInstance };
}
