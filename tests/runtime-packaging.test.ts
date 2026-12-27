import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("packaged runtime entry points", () => {
  it("starts Electron against the built standalone shared authority", async () => {
    const packageJson = JSON.parse(await fs.readFile("package.json", "utf8")) as {
      scripts: Record<string, string>;
      build: {
        files: string[];
        asarUnpack: string[];
        directories: { output: string };
        nsis: { artifactName: string };
        portable: { artifactName: string };
      };
    };
    const electronMain = await fs.readFile("electron/main.cjs", "utf8");

    expect(packageJson.scripts["build:node"]).toContain("--entry.standalone src/server/standalone.ts");
    expect(packageJson.scripts["desktop:server"]).toBe("tsx src/server/standalone.ts --port 5190");
    expect(packageJson.scripts.desktop).toBe("npm run build && electron .");
    expect(packageJson.scripts.desktop).not.toContain("npm:desktop:server");
    expect(packageJson.scripts.start).toContain("dist-node/standalone.js");
    expect(electronMain).toContain('if (await client.readAuthority())');
    expect(electronMain).toContain('connection = await client.connectAuthority()');
    expect(electronMain).toContain('connection = await client.ensureAuthority({');
    expect(electronMain).toContain('const serviceRoot = runtime ? path.join(runtime, "resources", "app.asar") : root;');
    expect(electronMain).toContain('path.join(serviceRoot, "dist-node", "standalone.js")');
    expect(electronMain).toContain('ELECTRON_RUN_AS_NODE: "1"');
    expect(packageJson.build.files).toContain("dist-node/**");
    expect(packageJson.build.asarUnpack).toContain("examples/**");
    expect(packageJson.build.asarUnpack).toContain("scripts/demo-target.mjs");
    expect(packageJson.build.directories.output).toBe("release");
    expect(packageJson.build.nsis.artifactName).not.toBe(packageJson.build.portable.artifactName);
  });

  it("only permits reviewed, version-pinned native build install scripts", async () => {
    const packageJson = JSON.parse(await fs.readFile("package.json", "utf8")) as {
      allowScripts: Record<string, boolean>;
    };
    const packageLock = JSON.parse(await fs.readFile("package-lock.json", "utf8")) as {
      packages: Record<string, { version?: string; hasInstallScript?: boolean }>;
    };
    const approved: Record<string, string> = {
      "electron@37.10.3": "node_modules/electron",
      "electron-winstaller@5.4.0": "node_modules/electron-winstaller",
      "esbuild@0.27.7": "node_modules/esbuild",
      "esbuild@0.28.2": "node_modules/tsx/node_modules/esbuild"
    };

    expect(packageJson.allowScripts).toEqual(Object.fromEntries(
      Object.keys(approved).map(name => [name, true])
    ));
    for (const [pin, location] of Object.entries(approved)) {
      const version = pin.slice(pin.lastIndexOf("@") + 1);
      expect(packageLock.packages[location]?.version).toBe(version);
      expect(packageLock.packages[location]?.hasInstallScript).toBe(true);
    }
  });

  it("pins patched production Sharp, platform binaries, and proxy-addr", async () => {
    const packageJson = JSON.parse(await fs.readFile("package.json", "utf8")) as {
      version: string;
      dependencies: Record<string, string>;
    };
    const packageLock = JSON.parse(await fs.readFile("package-lock.json", "utf8")) as {
      packages: Record<string, { version?: string; optionalDependencies?: Record<string, string> }>;
    };
    const resolvedSharp = packageLock.packages["node_modules/sharp"];

    expect(packageJson.dependencies.sharp).toBe("^0.35.5");
    expect(packageLock.packages[""].version).toBe(packageJson.version);
    expect(packageLock.packages[""].optionalDependencies).toBeUndefined();
    expect(resolvedSharp?.version).toBe("0.35.5");
    expect(packageLock.packages["node_modules/proxy-addr"]?.version).toBe("2.0.8");
    for (const [name, version] of Object.entries(resolvedSharp?.optionalDependencies ?? {})) {
      expect(packageLock.packages[`node_modules/${name}`]?.version).toBe(version);
    }
  });
});
