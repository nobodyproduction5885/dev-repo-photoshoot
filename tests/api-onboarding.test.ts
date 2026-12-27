import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServices } from "../src/server/services";
import { createApiApp } from "../src/server/api";
import type { OnboardingProjectDraft, ProjectConfigurationPreview, RepositoryInspection } from "../src/shared/onboarding";

describe.sequential("guided onboarding API", () => {
  let home: string;
  let root: string;
  let server: Server | undefined;
  let origin = "";
  let previousHome: string | undefined;
  let previousDisable: string | undefined;

  const request = async (pathname: string, body?: unknown) => fetch(`${origin}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      "x-photoshoot-token": "test-token"
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-onboarding-api-home-"));
    root = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-onboarding-api-project-"));
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
      name: "api-vite-app",
      scripts: { dev: "vite" },
      devDependencies: { vite: "7" }
    }), "utf8");

    previousHome = process.env.PHOTOSHOOT_HOME;
    previousDisable = process.env.PHOTOSHOOT_DISABLE_DEMO;
    process.env.PHOTOSHOOT_HOME = home;
    process.env.PHOTOSHOOT_DISABLE_DEMO = "1";
    const services = await createServices();
    const app = createApiApp(services, { apiToken: "test-token" });
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const address = server?.address();
        if (!address || typeof address === "string") throw new Error("No test port");
        origin = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
    if (previousHome === undefined) delete process.env.PHOTOSHOOT_HOME;
    else process.env.PHOTOSHOOT_HOME = previousHome;
    if (previousDisable === undefined) delete process.env.PHOTOSHOOT_DISABLE_DEMO;
    else process.env.PHOTOSHOOT_DISABLE_DEMO = previousDisable;
    await Promise.all([
      fs.rm(home, { recursive: true, force: true }),
      fs.rm(root, { recursive: true, force: true })
    ]);
  });

  it("requires the local API token before repository inspection", async () => {
    const response = await fetch(`${origin}/api/onboarding/inspect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root })
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("inspects, previews, confirms, and applies without exposing the legacy write bypass", async () => {
    const inspectionResponse = await request("/api/onboarding/inspect", { root });
    expect(inspectionResponse.status).toBe(200);
    const inspection = await inspectionResponse.json() as RepositoryInspection;
    expect(inspection.candidates[0].framework).toBe("vite");
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();

    const draft: OnboardingProjectDraft = {
      root,
      name: "API Vite App",
      plan: {
        candidateId: inspection.candidates[0].id,
        candidateFingerprint: inspection.candidates[0].candidateFingerprint,
        framework: inspection.candidates[0].framework,
        workingDirectory: inspection.candidates[0].workingDirectory,
        startCommand: inspection.candidates[0].startCommand,
        url: inspection.candidates[0].url,
        readyPath: inspection.candidates[0].readyPath,
        initialPath: inspection.candidates[0].initialPath,
        environment: inspection.candidates[0].environment
      }
    };
    const previewResponse = await request("/api/onboarding/preview", { draft });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as ProjectConfigurationPreview;
    expect(preview.safeToApply).toBe(true);
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();

    const unconfirmed = await request("/api/onboarding/apply", {
      draft: preview.draft,
      inspectionFingerprint: preview.inspectionFingerprint,
      planFingerprint: preview.planFingerprint,
      expectedRevision: preview.revision,
      trustConfirmed: false
    });
    expect(unconfirmed.status).toBe(403);
    expect(await unconfirmed.json()).toMatchObject({ code: "TRUST_CONFIRMATION_REQUIRED" });

    const legacy = await request("/api/projects/create", {
      root,
      name: "Bypass",
      url: "http://127.0.0.1:4000"
    });
    expect(legacy.status).toBe(410);
    expect(await legacy.json()).toMatchObject({ code: "GUIDED_ONBOARDING_REQUIRED" });

    const applyResponse = await request("/api/onboarding/apply", {
      draft: preview.draft,
      inspectionFingerprint: preview.inspectionFingerprint,
      planFingerprint: preview.planFingerprint,
      expectedRevision: preview.revision,
      trustConfirmed: true
    });
    expect(applyResponse.status).toBe(201);
    expect(await applyResponse.json()).toMatchObject({
      project: { manifest: { id: "api-vite-app" } },
      createdFiles: expect.arrayContaining([".photoshoot/project.json"])
    });
    await expect(fs.access(path.join(root, ".photoshoot", "project.json"))).resolves.toBeUndefined();
  });

  it("returns stable 400, 409, and 410 codes instead of generic 500 responses", async () => {
    const invalidBody = await request("/api/onboarding/preview", { draft: { root, unexpected: true } });
    expect(invalidBody.status).toBe(400);
    expect(await invalidBody.json()).toMatchObject({ code: "UNEXPECTED_ONBOARDING_FIELD" });

    const inspection = await (await request("/api/onboarding/inspect", { root })).json() as RepositoryInspection;
    const preview = await (await request("/api/onboarding/preview", {
      draft: {
        root,
        name: "Stable API Target",
        plan: {
          candidateId: inspection.candidates[0].id,
          candidateFingerprint: inspection.candidates[0].candidateFingerprint,
          framework: inspection.candidates[0].framework,
          workingDirectory: inspection.candidates[0].workingDirectory,
          startCommand: inspection.candidates[0].startCommand,
          url: inspection.candidates[0].url,
          readyPath: inspection.candidates[0].readyPath,
          initialPath: inspection.candidates[0].initialPath,
          environment: inspection.candidates[0].environment
        }
      }
    })).json() as ProjectConfigurationPreview;
    const changed = await request("/api/onboarding/apply", {
      draft: { ...preview.draft, plan: { ...preview.draft.plan, startCommand: "npm run changed" } },
      inspectionFingerprint: preview.inspectionFingerprint,
      planFingerprint: preview.planFingerprint,
      expectedRevision: preview.revision,
      trustConfirmed: true
    });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ code: "ONBOARDING_PLAN_CHANGED" });

    const legacy = await request("/api/projects/create", { root });
    expect(legacy.status).toBe(410);
    expect(await legacy.json()).toMatchObject({ code: "GUIDED_ONBOARDING_REQUIRED" });
  });

  it("launch-tests the exact confirmed API preview without writing manifests", async () => {
    await fs.writeFile(path.join(root, "server.mjs"), `
      import http from "node:http";
      const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
      const server = http.createServer((request, response) => {
        response.writeHead(request.url === "/health" ? 200 : 404);
        response.end("ok");
      });
      server.listen(port, "127.0.0.1");
    `, "utf8");
    const preview = await (await request("/api/onboarding/preview", {
      draft: {
        root,
        name: "API Launch Target",
        plan: {
          framework: "custom",
          workingDirectory: ".",
          startCommand: "${PHOTOSHOOT_NODE} server.mjs --port ${PHOTOSHOOT_PORT}",
          url: "http://127.0.0.1:${PHOTOSHOOT_PORT}",
          readyPath: "/health",
          initialPath: "/"
        }
      }
    })).json() as ProjectConfigurationPreview;
    const response = await request("/api/onboarding/test", {
      draft: preview.draft,
      inspectionFingerprint: preview.inspectionFingerprint,
      planFingerprint: preview.planFingerprint,
      trustConfirmed: true
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ passed: true, owned: true, cleanup: "stopped" });
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();
  });
});
