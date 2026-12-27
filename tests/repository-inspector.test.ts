import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { inspectRepository } from "../src/server/repository-inspector";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-inspect-"));
  temporaryDirectories.push(root);
  for (const [relative, content] of Object.entries(files)) {
    const filename = path.join(root, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content, "utf8");
  }
  return root;
}

describe("repository launch inspection", () => {
  it("detects a configurable static Node server and preserves a documented hash route", async () => {
    const root = await fixture({
      "package.json": JSON.stringify({
        name: "reader-app",
        scripts: { serve: "node ./app/tools/serve-app.mjs" }
      }),
      "package-lock.json": "{}",
      "README.md": "Open http://127.0.0.1:8000/#/read/bsb/psalms/23 after npm run serve.",
      "app/tools/serve-app.mjs": `
        function optionValue(name) { return process.argv[process.argv.indexOf(name) + 1]; }
        const host = optionValue("--host") || "127.0.0.1";
        const port = optionValue("--port") || 8000;
        console.log(host, port);
      `
    });

    const inspection = await inspectRepository(root);
    const candidate = inspection.candidates[0];
    expect(inspection.packageManager).toBe("npm");
    expect(candidate).toMatchObject({
      framework: "static-node",
      confidence: "high",
      workingDirectory: ".",
      readyPath: "/",
      initialPath: "/#/read/bsb/psalms/23"
    });
    expect(candidate.startCommand).toContain("npm run serve -- --host 127.0.0.1 --port ${PHOTOSHOOT_PORT}");
  });

  it("ranks a documented Streamlit entry point with its framework health route", async () => {
    const root = await fixture({
      "README.md": "Start with `streamlit run src/apps/web/app.py`.",
      "pyproject.toml": "dependencies = [\"streamlit>=1.50\"]",
      "src/apps/web/app.py": "import streamlit as st\nst.set_page_config(page_title='Demo')\nst.title('Snapshot Review')\n"
    });

    const inspection = await inspectRepository(root);
    expect(inspection.candidates[0]).toMatchObject({
      framework: "streamlit",
      confidence: "high",
      readyPath: "/_stcore/health",
      initialPath: "/"
    });
    expect(inspection.candidates[0].startCommand).toContain("src/apps/web/app.py");
    expect(inspection.candidates[0].startCommand).toContain("--server.port ${PHOTOSHOOT_PORT}");
    expect(inspection.candidates[0].environment).toEqual({
      PYTHONPATH: "${PROJECT_ROOT}${PATH_SEPARATOR}${PROJECT_ROOT}/src"
    });
  });

  it("uses package-manager-specific Vite and Next.js loopback commands", async () => {
    const viteRoot = await fixture({
      "package.json": JSON.stringify({ scripts: { dev: "vite" }, devDependencies: { vite: "7" } }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'"
    });
    const nextRoot = await fixture({
      "package.json": JSON.stringify({ scripts: { dev: "next dev" }, dependencies: { next: "15" } }),
      "yarn.lock": "# yarn lockfile"
    });

    expect((await inspectRepository(viteRoot)).candidates[0].startCommand)
      .toBe("pnpm run dev -- --host 127.0.0.1 --port ${PHOTOSHOOT_PORT}");
    expect((await inspectRepository(nextRoot)).candidates[0].startCommand)
      .toBe("yarn dev --hostname 127.0.0.1 --port ${PHOTOSHOOT_PORT}");
  });

  it("does not misclassify a repository-owned static server because Vite is also a dependency", async () => {
    const root = await fixture({
      "package.json": JSON.stringify({
        scripts: { dev: "vite", serve: "node server.mjs" },
        devDependencies: { vite: "7" }
      }),
      "server.mjs": "const port = process.argv[process.argv.indexOf('--port') + 1]; console.log(port);"
    });

    const inspection = await inspectRepository(root);
    expect(inspection.candidates.map((candidate) => candidate.framework)).toEqual(["vite", "static-node"]);
  });

  it("tracks full digests, invalidates config changes, and warns on malformed or oversized metadata", async () => {
    const root = await fixture({
      "package.json": "{ malformed",
      "README.md": "x".repeat(512_100),
      "vite.config.ts": "export default { server: { host: '127.0.0.1' } };"
    });
    const first = await inspectRepository(root);
    expect(first.warnings.join(" ")).toMatch(/malformed JSON/i);
    expect(first.warnings.join(" ")).toMatch(/text-read limit/i);

    await fs.writeFile(path.join(root, "vite.config.ts"), "export default { server: { strictPort: true } };", "utf8");
    const second = await inspectRepository(root);
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });

  it("ignores symlinked metadata that could resolve outside the repository", async () => {
    const root = await fixture({ "package.json": JSON.stringify({ name: "safe-root" }) });
    const outside = await fixture({
      "outside-server.mjs": "process.env.SHOULD_NOT_BE_INSPECTED = '1';"
    });
    try {
      await fs.symlink(path.join(outside, "outside-server.mjs"), path.join(root, "server.mjs"), "file");
    } catch (error) {
      if (error instanceof Error && "code" in error && ["EPERM", "EACCES"].includes(String(error.code))) return;
      throw error;
    }

    const inspection = await inspectRepository(root);
    expect(inspection.evidence.some((item) => item.path === "server.mjs")).toBe(false);
  });

  it("canonicalizes Windows path casing and separators before fingerprinting", async () => {
    const root = await fixture({ "package.json": JSON.stringify({ name: "case-target" }) });
    const first = await inspectRepository(root);
    const alternate = process.platform === "win32"
      ? root.toUpperCase().replaceAll("\\", "/")
      : root;
    const second = await inspectRepository(alternate);
    expect(second.root).toBe(first.root);
    expect(second.fingerprint).toBe(first.fingerprint);
  });

  it("detects Django but warns that state and authentication require review", async () => {
    const root = await fixture({
      "manage.py": "import os\nos.environ.setdefault('DJANGO_SETTINGS_MODULE', 'demo.settings')\n",
      "requirements.txt": "Django==5.2\n"
    });

    const inspection = await inspectRepository(root);
    const candidate = inspection.candidates.find((item) => item.framework === "django");
    expect(candidate?.startCommand).toBe("python manage.py runserver 127.0.0.1:${PHOTOSHOOT_PORT} --noreload");
    expect(candidate?.warnings.join(" ")).toMatch(/fixtures|authentication/i);
    expect(candidate?.environment).toBeUndefined();
  });

  it("does not misclassify capture, test, or build scripts as application servers", async () => {
    const root = await fixture({
      "package.json": JSON.stringify({
        name: "tools-only",
        scripts: {
          "screenshots:public": "node tools/capture-public-screenshots.mjs",
          "test:browser": "node tests/interaction-test.mjs",
          build: "vite build"
        },
        devDependencies: { vite: "^7.0.0" }
      }),
      "tools/capture-public-screenshots.mjs": "console.log('capture')",
      "tests/interaction-test.mjs": "console.log('test')"
    });

    const inspection = await inspectRepository(root);
    expect(inspection.candidates).toHaveLength(1);
    expect(inspection.candidates[0].framework).toBe("custom");
    expect(inspection.candidates[0].startCommand).toBeUndefined();
  });

  it("remains read-only and reports existing photoshoot configuration", async () => {
    const root = await fixture({
      "package.json": JSON.stringify({ scripts: { serve: "node server.mjs" } }),
      "server.mjs": "await import('node:fs/promises').then(fs => fs.writeFile('should-not-exist', 'executed'));",
      ".photoshoot/project.json": "{}"
    });

    const inspection = await inspectRepository(root);
    expect(inspection.existingConfiguration).toBe(true);
    expect(inspection.evidence.some((item) => item.kind === "existing-config")).toBe(true);
    await expect(fs.access(path.join(root, "should-not-exist"))).rejects.toThrow();
  });
});
