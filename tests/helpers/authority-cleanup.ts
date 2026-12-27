import fs from "node:fs/promises";
import path from "node:path";
import { endpointSchema, requestAuthority } from "../../src/client/authority.js";

/** Only call for a unique temporary home created by the test, never the user's runtime. */
export async function stopTestAuthority(home: string): Promise<void> {
  const filename = path.join(home, "authority.json");
  let content: string;
  try { content = await fs.readFile(filename, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const endpoint = endpointSchema.parse(JSON.parse(content));
  await requestAuthority(endpoint, "/api/platform/stop", { instanceId: endpoint.instanceId, confirmed: true }, 5000);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    let alive = true;
    try { process.kill(endpoint.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; alive = false; }
    if (!alive) {
      const descriptor = await fs.stat(filename).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
      const lease = await fs.stat(path.join(home, "authority.lock.json")).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
      if (descriptor || lease) throw new Error("Test authority exited without releasing its lease; retain the home for diagnosis.");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Test authority did not stop cleanly; do not delete its active runtime home.");
}
