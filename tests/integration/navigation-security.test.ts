import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { installTargetNavigationGuard } from "../../src/server/browser-security";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No integration port");
  return `http://127.0.0.1:${address.port}`;
}

describe.sequential("target navigation guard", () => {
  let targetServer: Server;
  let outsideServer: Server;
  let targetOrigin = "";
  let outsideOrigin = "";
  let browser: Browser | undefined;
  let outsideHits = 0;

  beforeEach(async () => {
    outsideHits = 0;
    outsideServer = createServer((_request, response) => {
      outsideHits++;
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<h1>outside</h1>");
    });
    outsideOrigin = await listen(outsideServer);

    targetServer = createServer((request, response) => {
      if (request.url === "/local-redirect") {
        response.writeHead(302, { location: "/inside?ready=1#ok" });
        response.end();
        return;
      }
      if (request.url === "/chain") {
        response.writeHead(302, { location: "/redirect" });
        response.end();
        return;
      }
      if (request.url === "/redirect") {
        response.writeHead(302, { location: `${outsideOrigin}/escaped` });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<a id="escape" href="${outsideOrigin}/escaped">escape</a><a id="popup" target="_blank" href="${outsideOrigin}/popup">popup</a><button id="blank" onclick="window.popup = window.open('about:blank')">blank</button><h1>inside</h1>`);
    });
    targetOrigin = await listen(targetServer);
    browser = await chromium.launch({ headless: true, args: ["--no-proxy-server"] });
  });

  afterEach(async () => {
    await browser?.close();
    await Promise.all([
      new Promise<void>((resolve) => targetServer.close(() => resolve())),
      new Promise<void>((resolve) => outsideServer.close(() => resolve()))
    ]);
  });

  it("allows the approved origin and blocks redirect and click navigation to another origin", async () => {
    const context = await browser!.newContext();
    const page = await installTargetNavigationGuard(context, targetOrigin, {
      kind: "web",
      url: targetOrigin,
      allowRemote: false
    });

    await page.goto(`${targetOrigin}/`);
    await expect(page.goto(`${targetOrigin}/redirect`)).rejects.toThrow();
    expect(page.url()).not.toContain(outsideOrigin);
    await expect.poll(() => page.content()).not.toContain("<h1>outside</h1>");
    expect(outsideHits).toBe(0);

    await page.goto(`${targetOrigin}/`);
    await page.locator("#escape").click().catch(() => undefined);
    await page.waitForTimeout(150);
    expect(page.url()).not.toContain(outsideOrigin);
    await expect.poll(() => page.content()).not.toContain("<h1>outside</h1>");
    expect(outsideHits).toBe(0);
  });
  it("preserves same-origin paths, query, hash, parent paths and redirects", async () => {
    const context = await browser!.newContext({ serviceWorkers: "block" });
    const page = await installTargetNavigationGuard(context, targetOrigin, { kind: "web", url: targetOrigin });
    for (const route of ["/inside", "/inside?query=1", "/inside#hash", "/base/../inside", "/local-redirect"]) {
      await page.goto(`${targetOrigin}${route}`);
      expect(new URL(page.url()).origin).toBe(targetOrigin);
      expect(await page.locator("h1").innerText()).toBe("inside");
    }
    expect(page.url()).toBe(`${targetOrigin}/inside?ready=1#ok`);
  });

  it("blocks a foreign redirect after a same-origin redirect without contacting the foreign server", async () => {
    const context = await browser!.newContext({ serviceWorkers: "block" });
    const page = await installTargetNavigationGuard(context, targetOrigin, { kind: "web", url: targetOrigin });
    await expect(page.goto(`${targetOrigin}/chain`)).rejects.toThrow();
    expect(outsideHits).toBe(0);
    await expect.poll(() => page.content()).not.toContain("<h1>outside</h1>");
  });

  it("blocks target=_blank and script-created blank windows before use", async () => {
    const context = await browser!.newContext({ serviceWorkers: "block" });
    const page = await installTargetNavigationGuard(context, targetOrigin, { kind: "web", url: targetOrigin });
    await page.goto(targetOrigin);
    await page.locator("#popup").click();
    await page.locator("#blank").click();
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => (window as typeof window & { popup: Window | null }).popup)).toBe(null);
    expect(context.pages()).toHaveLength(1);
    expect(outsideHits).toBe(0);
  });

});
