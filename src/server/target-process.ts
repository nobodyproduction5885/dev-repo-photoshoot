import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { resolveInsideReal } from "./contained-path.js";
import path from "node:path";
import process from "node:process";
import type { LoadedProject } from "../shared/types.js";
import { assertSafeTargetUrl, assertTargetOrigin, resolveTargetUrl } from "../shared/security.js";

export interface RunningTarget {
  url: string;
  owned: boolean;
  process?: ChildProcess;
  logs: string[];
  stop: () => Promise<void>;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Could not allocate a local port."));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

export class TargetLaunchError extends Error {
  constructor(
    message: string,
    public readonly logs: string[],
    public readonly targetUrl: string
  ) {
    super(message);
    this.name = "TargetLaunchError";
  }
}

function expand(value: string, variables: Record<string, string>): string {
  return value.replace(/\$\{([^}]+)\}/g, (_match, name: string) => {
    if (!(name in variables)) throw new Error(`Unsupported target variable: ${name}`);
    return variables[name];
  });
}

export function expandTargetEnvironment(
  environment: Record<string, string> | undefined,
  variables: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment ?? {}).map(([key, value]) => [key, expand(value, variables)])
  );
}

function commandArgument(value: string): string {
  return `"${value}"`;
}

export function isReadyStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

// Internal only: callers must supply the reviewed web-target policy. This helper
// must never manufacture allowRemote=true or become a raw arbitrary-URL probe.
async function probeReadiness(
  url: string,
  target: Extract<LoadedProject["manifest"]["target"], { kind: "web" }>
): Promise<{ ready: boolean; detail: string }> {
  let current = assertSafeTargetUrl(url, target).toString();
  const visited = new Set<string>();
  const signal = AbortSignal.timeout(1200);
  try {
    for (let hop = 0; hop <= 10; hop++) {
      if (visited.has(current)) return { ready: false, detail: `Readiness redirect loop: ${current}` };
      visited.add(current);
      const response = await fetch(current, { signal, redirect: "manual" });
      await response.body?.cancel();
      if (isReadyStatus(response.status)) return { ready: true, detail: `HTTP ${response.status}: ${current}` };
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        current = assertTargetOrigin(url, new URL(location, current).toString(), target).toString();
        continue;
      }
      return { ready: false, detail: `HTTP ${response.status}: ${current}` };
    }
    return { ready: false, detail: "Readiness redirect limit exceeded." };
  } catch (error) {
    return { ready: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

async function waitUntilReady(
  url: string,
  timeoutMs: number,
  target: Extract<LoadedProject["manifest"]["target"], { kind: "web" }>,
  child?: ChildProcess,
  spawnFailure?: () => Error | undefined
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let detail = "No response";
  while (Date.now() < deadline) {
    const error = spawnFailure?.();
    if (error) throw new Error(`Target process failed to start: ${error.message}`);
    if (child && child.exitCode !== null) {
      throw new Error(`Target process exited before becoming ready (code ${child.exitCode}). Last readiness result: ${detail}`);
    }
    const result = await probeReadiness(url, target);
    const failure = spawnFailure?.();
    if (failure) throw new Error(`Target process failed to start: ${failure.message}`);
    if (result.ready) return;
    detail = result.detail;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Target did not become ready with a successful response within ${timeoutMs}ms: ${url}. Last readiness result: ${detail}`);
}

async function stopProcess(child: ChildProcess, graceMs: number): Promise<void> {
  if (!child.pid) return;
  if (child.exitCode !== null) return;

  if (process.platform === "win32") {
    const result = await new Promise<{ code: number | null; error?: Error; output: string }>((resolve) => {
      const output: Buffer[] = [];
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      killer.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
      killer.stderr?.on("data", (chunk: Buffer) => output.push(chunk));
      killer.once("exit", (code) => resolve({ code, output: Buffer.concat(output).toString("utf8").trim() }));
      killer.once("error", (error) => resolve({ code: null, error, output: Buffer.concat(output).toString("utf8").trim() }));
    });
    if (result.error || result.code !== 0) {
      const deadline = Date.now() + Math.min(graceMs, 500);
      while (child.exitCode === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (child.exitCode !== null) return;
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      const detail = result.output || result.error?.message || `exit code ${String(result.code)}`;
      throw new Error(`Could not stop owned Windows target process tree ${child.pid}: ${detail}`);
    }
    return;
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }

  if (child.exitCode !== null) return;

  const deadline = Date.now() + graceMs;
  while (child.exitCode === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (child.exitCode === null) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

export async function startTarget(project: LoadedProject): Promise<RunningTarget> {
  const target = project.manifest.target;
  if (target.kind !== "web") throw new Error("Web launch requires a web target.");
  const port = await findFreePort();
  const environmentVariables = {
    PHOTOSHOOT_PORT: String(port),
    PHOTOSHOOT_NODE: process.execPath,
    PROJECT_ROOT: project.root,
    PATH_SEPARATOR: path.delimiter
  };
  const commandVariables = {
    ...environmentVariables,
    PHOTOSHOOT_NODE: commandArgument(process.execPath)
  };
  const url = expand(target.url, environmentVariables);
  assertSafeTargetUrl(url, target);
  const readyPath = target.readyPath || "/";
  const readyUrl = resolveTargetUrl(url, readyPath, target).toString();
  const logs: string[] = [];

  if (target.reuseExisting && (await probeReadiness(readyUrl, target)).ready) {
    return {
      url,
      owned: false,
      logs,
      stop: async () => undefined
    };
  }

  if (!target.startCommand) {
    await waitUntilReady(readyUrl, target.healthTimeoutMs ?? 30000, target);
    return {
      url,
      owned: false,
      logs,
      stop: async () => undefined
    };
  }

  const usesBundledNode = target.startCommand.includes("${PHOTOSHOOT_NODE}");
  const command = expand(target.startCommand, commandVariables);
  const workingDirectory = await resolveInsideReal(project.root, target.workingDirectory || ".");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...expandTargetEnvironment(target.environment, environmentVariables),
    PHOTOSHOOT_PORT: String(port),
    PHOTOSHOOT_NODE_BINARY: process.execPath,
    PROJECT_ROOT: project.root,
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1"
  };
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;
  delete env.ALL_PROXY;
  delete env.http_proxy;
  delete env.https_proxy;
  delete env.all_proxy;
  if (!usesBundledNode) delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(command, {
    cwd: workingDirectory,
    env,
    shell: true,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"]
  });

  let spawnError: Error | undefined;
  child.once("error", error => { spawnError = error; });

  const record = (chunk: Buffer): void => {
    const text = chunk.toString("utf8");
    logs.push(...text.split(/\r?\n/).filter(Boolean).slice(-100));
    if (logs.length > 300) logs.splice(0, logs.length - 300);
  };
  child.stdout?.on("data", record);
  child.stderr?.on("data", record);

  try {
    await waitUntilReady(readyUrl, target.healthTimeoutMs ?? 45000, target, child, () => spawnError);
  } catch (error) {
    let cleanupDetail = "";
    try { await stopProcess(child, target.shutdownGraceMs ?? 1500); }
    catch (cleanupError) { cleanupDetail = `\nTarget cleanup failed: ${String(cleanupError)}`; }
    const tail = logs.slice(-20).join("\n");
    throw new TargetLaunchError(
      `${error instanceof Error ? error.message : String(error)}${tail ? `\n${tail}` : ""}${cleanupDetail}`,
      logs.slice(-30),
      url
    );
  }

  return {
    url,
    owned: true,
    process: child,
    logs,
    stop: () => stopProcess(child, target.shutdownGraceMs ?? 1500)
  };
}
