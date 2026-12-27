import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { APP_VERSION } from "../src/shared/version";

const temporaryHomes: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryHomes.splice(0).map((home) => fs.rm(home, { recursive: true, force: true })));
});

describe("application version surfaces", () => {
  it("uses package metadata as the authoritative release version", async () => {
    const packageJson = JSON.parse(await fs.readFile("package.json", "utf8")) as { version: string };
    const packageLock = JSON.parse(await fs.readFile("package-lock.json", "utf8")) as {
      version: string;
      packages: Record<string, { version?: string }>;
    };

    expect(APP_VERSION).toBe("0.3.0");
    expect(APP_VERSION).toBe(packageJson.version);
    expect(packageLock.version).toBe(APP_VERSION);
    expect(packageLock.packages[""]?.version).toBe(APP_VERSION);
  });

  it("reports the authoritative version from the CLI", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--version"], {
      cwd: process.cwd(),
      encoding: "utf8"
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(APP_VERSION);
  });

  it("reports the authoritative version from MCP initialize", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-version-"));
    temporaryHomes.push(home);
    const request = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" }
    });
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/mcp.ts"], {
      cwd: process.cwd(),
      encoding: "utf8",
      input: `${request}\n`,
      env: {
        ...process.env,
        PHOTOSHOOT_HOME: home,
        PHOTOSHOOT_DISABLE_DEMO: "1"
      }
    });

    expect(result.status, result.stderr).toBe(0);
    const response = JSON.parse(result.stdout.trim()) as {
      result: { serverInfo: { version: string } };
    };
    expect(response.result.serverInfo.version).toBe(APP_VERSION);
  });

  it("wires the mounted Studio version mark to the shared version export", async () => {
    const shell = await fs.readFile("src/App.tsx", "utf8");
    const core = await fs.readFile("src/App-core.tsx", "utf8");

    expect(shell).toContain('import CoreStudio from "./App-core";');
    expect(shell).toContain("<CoreStudio />");
    expect(core).toContain('import { APP_VERSION } from "./shared/version";');
    expect(core).toContain('<span className="version-mark">v{APP_VERSION}</span>');
    expect(core).not.toMatch(/v0\.1/);
  });
});
