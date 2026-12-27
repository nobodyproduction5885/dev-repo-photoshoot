import { createServer, type Server, type RequestListener } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startTarget } from "../src/server/target-process";
import type { LoadedProject } from "../src/shared/types";

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); });
async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler); servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return `http://127.0.0.1:${address.port}`;
}
function project(url: string, readyPath = "/"): LoadedProject {
  return { root: process.cwd(), manifest: { version: 1, id: "ready", name: "Ready", repositoryRoot: ".", target: { kind: "web", url, readyPath, healthTimeoutMs: 1000 } }, shots: [], scenes: [], packs: [] };
}
describe("HTTP readiness", () => {
  it("rejects an unreviewed remote readiness target before network probing", async () => {
    await expect(startTarget(project("https://example.com"))).rejects.toThrow(/Remote target/);
  });
  it.each([200, 204])("accepts HTTP %s", async status => {
    const url = await serve((_req, res) => { res.writeHead(status); res.end(); });
    const target = await startTarget(project(url)); expect(target.owned).toBe(false); await target.stop();
  });
  it.each([401, 403, 404, 500, 503])("rejects HTTP %s with status diagnostics", async status => {
    const url = await serve((_req, res) => { res.writeHead(status); res.end(); });
    await expect(startTarget(project(url))).rejects.toThrow(new RegExp(`HTTP ${status}`));
  });
  it("rejects a foreign redirect before making a foreign readiness request", async () => {
    let hits = 0;
    const outside = await serve((_req, res) => { hits++; res.end("ok"); });
    const url = await serve((_req, res) => { res.writeHead(302, { location: outside }); res.end(); });
    await expect(startTarget(project(url))).rejects.toThrow(/origin/);
    expect(hits).toBe(0);
  });
  it("rejects redirect-only responses and loops", async () => {
    for (const location of [undefined, "/"]) {
      const url = await serve((_req, res) => { res.writeHead(302, location ? { location } : {}); res.end(); });
      await expect(startTarget(project(url))).rejects.toThrow(/redirect|HTTP 302/i);
    }
  });
  it.each(["/", "/index.html", "/_stcore/health"])("preserves the Vite/static/Streamlit endpoint contract: %s", async readyPath => {
    const url = await serve((req, res) => {
      if (req.url === "/redirect") res.writeHead(302, { location: readyPath });
      else res.writeHead(req.url === readyPath ? 200 : 404);
      res.end("ok");
    });
    const target = await startTarget(project(url, "/redirect")); await target.stop();
  });
});
