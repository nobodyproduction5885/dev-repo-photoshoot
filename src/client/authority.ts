import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { z } from "zod";
import { getAppPaths } from "../server/paths.js";

export const endpointSchema = z.object({ schemaVersion: z.literal(1), kind: z.literal("repo-photoshoot.authority"), instanceId: z.string().uuid(), pid: z.number().int().positive(), startedAt: z.string(), origin: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/), token: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type AuthorityEndpoint = z.infer<typeof endpointSchema>;
const endpointFile = () => path.join(getAppPaths().home, "authority.json");
function incompleteDescriptor(): Error & { code: string } {
  return Object.assign(new Error("Authority descriptor is incomplete; do not reuse transient state or delete a lease."), { code: "AUTHORITY_DESCRIPTOR_INCOMPLETE" });
}
export async function readAuthority(): Promise<AuthorityEndpoint | undefined> {
  let stat;
  try { stat = await fs.lstat(endpointFile()); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) throw new Error("Unsafe authority descriptor.");
  if (process.platform !== "win32" && (stat.mode & 0o077)) throw new Error("Authority descriptor must be owner-readable only.");
  const text = await fs.readFile(endpointFile(), "utf8");
  if (Buffer.byteLength(text) > 8192) throw new Error("Authority descriptor exceeds its limit.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw incompleteDescriptor(); }
  const endpoint = endpointSchema.parse(value);
  if (Number(new URL(endpoint.origin).port) > 65535) throw new Error("Invalid authority port.");
  return Object.freeze(endpoint);
}
async function responseJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Authority returned no response.");
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 32 * 1024 * 1024) throw new Error("Authority response exceeds limit."); chunks.push(value); }
  } catch (e) { await reader.cancel().catch(() => undefined); throw e; }
  finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Authority returned invalid JSON."); }
}
export async function requestAuthority<T = unknown>(endpoint: AuthorityEndpoint, route: string, body?: unknown, timeoutMs = 180000): Promise<T> {
  endpointSchema.parse(endpoint);
  if (!route.startsWith("/api/") || route.includes("\\") || route.includes("#") || route.includes("..")) throw new Error("Expected a fixed local API route.");
  const url = new URL(route, endpoint.origin);
  if (url.origin !== endpoint.origin || !url.pathname.startsWith("/api/")) throw new Error("API route escaped the reviewed authority.");
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    headers: { "content-type": "application/json", authorization: "Bearer " + endpoint.token, "x-photoshoot-instance": endpoint.instanceId }, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await responseJson(response);
  if (!response.ok) { const error = value as { error?: string; code?: string }; throw new Error(`${error.code ?? response.status}: ${error.error ?? "Authority request failed"}`); }
  return value as T;
}
export async function connectAuthority(): Promise<AuthorityEndpoint> {
  const endpoint = await readAuthority();
  if (!endpoint) throw new Error("AUTHORITY_NOT_RUNNING: run repo-photoshoot service start first.");
  const identity = await requestAuthority<{ kind: string; instanceId: string }>(endpoint, "/api/platform/identity", undefined, 3000);
  if (identity.kind !== endpoint.kind || identity.instanceId !== endpoint.instanceId) throw new Error("AUTHORITY_CHANGED: transient state cannot be reused.");
  return endpoint;
}
export async function call<T = unknown>(operation: string, input: unknown = {}, endpoint?: AuthorityEndpoint): Promise<T> {
  if (!/^[a-z][a-z0-9.-]{0,80}$/.test(operation)) throw new Error("Invalid operation name.");
  return requestAuthority<T>(endpoint ?? await connectAuthority(), "/api/platform/invoke/" + operation, input);
}

export interface AuthorityStartOptions { standalone?: string; executablePath?: string; environment?: NodeJS.ProcessEnv; }
const starting = new Map<string, Promise<AuthorityEndpoint>>();
/** Start only Photoshoot, coalescing concurrent requests for the same runtime home.
 * Existing or uncertain leases are never removed or replaced automatically. */
export async function ensureAuthority(options: AuthorityStartOptions = {}): Promise<AuthorityEndpoint> {
  const home = getAppPaths().home;
  if (options.environment?.PHOTOSHOOT_HOME && path.resolve(options.environment.PHOTOSHOOT_HOME) !== home) throw new Error("Authority startup home does not match the client's reviewed runtime home.");
  const previous = starting.get(home); if (previous) return previous;
  const pending = startOrConnect(home, options); starting.set(home, pending);
  try { return await pending; }
  finally { if (starting.get(home) === pending) starting.delete(home); }
}
async function startOrConnect(home: string, options: AuthorityStartOptions): Promise<AuthorityEndpoint> {
  let descriptorIncomplete = false;
  try { if (await readAuthority()) return connectAuthority(); }
  catch (error) { if ((error as { code?: string }).code !== "AUTHORITY_DESCRIPTOR_INCOMPLETE") throw error; descriptorIncomplete = true; }
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const lock = await fs.lstat(path.join(home, "authority.lock.json")).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  if (lock && (!lock.isFile() || lock.isSymbolicLink() || lock.size > 8192)) throw new Error("Unsafe authority lease.");
  let failure: Error | undefined;
  // A different client may be publishing its descriptor. Wait for it rather than
  // spawning an independent service graph or guessing that the lease is stale.
  if (!lock && !descriptorIncomplete) {
    let standalone = options.standalone ?? fileURLToPath(new URL("./standalone.js", import.meta.url));
    let source = false;
    if (!options.standalone && !(await fs.stat(standalone).catch(() => undefined))?.isFile()) {
      standalone = fileURLToPath(new URL("../server/standalone.ts", import.meta.url)); source = true;
    }
    await fs.access(standalone);
    const sourceRoot = source ? path.resolve(path.dirname(standalone), "../..") : path.resolve(path.dirname(standalone), "..");
    const packaged = path.basename(sourceRoot) === "app.asar";
    const resources = packaged ? path.dirname(sourceRoot) : undefined;
    const env: NodeJS.ProcessEnv = { ...process.env, PHOTOSHOOT_STATIC_DIR: path.join(sourceRoot, "dist"), ...options.environment, PHOTOSHOOT_HOME: home };
    if (packaged) {
      env.ELECTRON_RUN_AS_NODE = "1";
      env.PHOTOSHOOT_APP_ROOT ??= sourceRoot + ".unpacked";
      env.PHOTOSHOOT_DEMO_ROOT ??= path.join(sourceRoot + ".unpacked", "examples", "demo-repo");
      env.PHOTOSHOOT_NATIVE_HELPER ??= path.join(resources!, "native", "x64", "photoshoot-wgc.exe");
    }
    for (const key of ["PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR", "PORTABLE_EXECUTABLE_APP_FILENAME"]) delete env[key];
    const log = await fs.open(path.join(home, "authority.log"), "a", 0o600);
    try {
      const child = spawn(options.executablePath ?? process.execPath, [...(source ? ["--import", "tsx"] : []), standalone, "--port", "0"], {
        cwd: resources ?? sourceRoot, env, detached: true, windowsHide: true, stdio: ["ignore", log.fd, log.fd]
      });
      child.once("error", error => { failure = error; }); child.unref();
    } finally { await log.close(); }
  }
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (failure) throw failure;
    try { if (await readAuthority()) return connectAuthority(); }
    catch (error) { if ((error as { code?: string }).code !== "AUTHORITY_DESCRIPTOR_INCOMPLETE") throw error; }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("AUTHORITY_START_FAILED: inspect authority.log; do not delete an uncertain lease or start a second authority.");
}
/** Long-lived clients pin their first connection. Restart the client explicitly
 * after an authority restart; never reconnect state-changing requests silently. */
export function createAuthoritySession(resolve: () => Promise<AuthorityEndpoint> = ensureAuthority) {
  let pinned: Promise<AuthorityEndpoint> | undefined;
  return () => { pinned ??= resolve(); return pinned; };
}
export function publicEndpoint(endpoint: AuthorityEndpoint) { const { token: _secret, ...safe } = endpoint; return safe; }
