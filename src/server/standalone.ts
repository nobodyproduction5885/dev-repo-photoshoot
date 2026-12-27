import type { Server } from "node:http";
import { createApiApp, authorityBusy } from "./api.js";
import { createServices, type Services } from "./services.js";
import { acquireAuthority } from "./authority-host.js";
import { APP_VERSION } from "../shared/version.js";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error("Missing argument value: " + name);
  return value;
}
const port = Number(argument("--port") ?? process.env.PHOTOSHOOT_API_PORT ?? 0);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid local API port.");
const lease = await acquireAuthority();
let services: Services;
try { services = await createServices(); }
catch (error) { await lease.release().catch(cleanup => console.error("Startup lease cleanup:", cleanup)); throw error; }
let server: Server;
let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  // An interrupted client must not kill another client's in-flight capture or approval.
  const drainDeadline = Date.now() + 30000;
  while (authorityBusy(services) && Date.now() < drainDeadline) await new Promise(resolve => setTimeout(resolve, 100));
  if (authorityBusy(services)) {
    closing = false;
    console.error("AUTHORITY_BUSY: graceful stop refused while owned evidence work is active; retry stop when it finishes.");
    return;
  }
  const deadline = setTimeout(() => { console.error("Authority cleanup timed out; lease retained for explicit recovery."); process.exit(1); }, 15000); deadline.unref();
  const serverClosed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  server.closeIdleConnections();
  const results = await Promise.allSettled([
    serverClosed,
    Promise.resolve().then(() => services.recording.close()),
    Promise.resolve().then(() => services.capture.windows.close()),
    Promise.resolve().then(() => services.checkpoints.close()),
    Promise.resolve().then(() => services.webCheckpoints.close()),
    Promise.resolve().then(() => services.assets.close())
  ]);
  if (results.some(result => result.status === "rejected")) {
    for (const result of results) if (result.status === "rejected") console.error("Authority cleanup failed:", result.reason);
    process.exit(1); // retain lease; never report a clean release after failed cleanup
  }
  try { await lease.release(); clearTimeout(deadline); process.exit(0); }
  catch (error) { console.error(error); process.exit(1); }
}
const app = createApiApp(services, {
  apiToken: lease.token, authority: { instanceId: lease.instanceId, startedAt: lease.startedAt },
  staticDirectory: argument("--static") ?? process.env.PHOTOSHOOT_STATIC_DIR,
  version: APP_VERSION, isStopping: () => closing, requestShutdown: () => { void shutdown(); }
});
server = app.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") { void shutdown(); return; }
  void lease.publish(address.port).then(endpoint => {
    process.stdout.write(`Repo Photoshoot authority ${endpoint.instanceId} listening at ${endpoint.origin}\n`);
  }).catch(error => { console.error(error); void shutdown(); });
});
server.once("error", error => { console.error(error); void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
