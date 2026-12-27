import { describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createApiApp } from "../src/server/api.js";
import type { Services } from "../src/server/services.js";

describe("explicit REST approval and Studio dialog ownership", () => {
  it("rejects missing, false or extra approval fields before accessing the run store", async () => {
    let reads = 0, writes = 0;
    const services = {
      runs: {
        get: async () => { reads++; return { id: "run", projectId: "project", shotId: "shot", status: "passed" }; },
        approve: async () => { writes++; return "approved.png"; }
      },
      projects: { get: async () => ({ manifest: { id: "project" } }) }
    } as unknown as Services;
    const app = createApiApp(services, { apiToken: "owner-token", authority: { instanceId: "current", startedAt: "2026-10-08T00:00:00Z" } });
    const server = await new Promise<Server>(resolve => { const value = app.listen(0, "127.0.0.1", () => resolve(value)); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: "Bearer owner-token", "content-type": "application/json", "x-photoshoot-instance": "current" };
    try {
      for (const body of [{}, { approvalConfirmed: false }, { approvalConfirmed: true, arbitrary: 1 }]) {
        const response = await fetch(origin + "/api/runs/run/approve", { method: "POST", headers, body: JSON.stringify(body) });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "APPROVAL_CONFIRMATION_REQUIRED" });
      }
      expect(reads).toBe(0); expect(writes).toBe(0);
      const response = await fetch(origin + "/api/runs/run/approve", { method: "POST", headers, body: JSON.stringify({ approvalConfirmed: true }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ approved: true, destination: "approved.png" });
      expect(reads).toBe(1); expect(writes).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
  it("binds the native picker to the authorized sender and REST client to explicit confirmation", async () => {
    const fs = await import("node:fs/promises");
    const client = await fs.readFile("src/api.ts", "utf8");
    const electron = await fs.readFile("electron/main.cjs", "utf8");
    expect(client).toContain("body: JSON.stringify({ approvalConfirmed: true })");
    const studioQa = await fs.readFile("scripts/qa-studio.mjs", "utf8");
    expect(studioQa).toContain('body: JSON.stringify({ approvalConfirmed: true })');
    expect(studioQa).not.toContain('approve`, { method: "POST", body: "{}" }');
    expect(electron).toContain("event.sender !== owner.webContents");
    expect(electron).toContain("senderOrigin !== connection.origin");
    expect(electron).toContain("dialog.showOpenDialog(owner");
  });
});
