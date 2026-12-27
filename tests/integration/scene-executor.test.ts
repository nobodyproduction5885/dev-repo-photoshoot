import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { installTargetNavigationGuard } from "../../src/server/browser-security";
import { executeSceneStep } from "../../src/server/scene-executor";
import type { ShotStep } from "../../src/shared/types";

describe("shared scene executor in guarded Chromium", () => {
  let server: Server; let browser: Browser; let page: Page; let origin: string;
  const viewport = { width: 800, height: 600 };
  beforeAll(async () => {
    server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`
      <style>body{height:2500px} #scroller{height:80px;width:160px;overflow:auto} #scroller div{height:800px}</style>
      <input id="entry"><select id="choice"><option>a</option><option>b</option></select>
      <button id="button" onclick="this.dataset.count=String(Number(this.dataset.count||0)+1)">Click</button>
      <button id="hover" onmouseenter="this.dataset.hovered='yes'">Hover</button>
      <div id="scroller"><div>Scroll</div></div>`); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("No port");
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport, serviceWorkers: "block" });
    page = await installTargetNavigationGuard(context, origin, { kind: "web", url: origin });
  });
  afterAll(async () => { await browser?.close(); await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }); });
  it("preserves goto, click, clickPoint, fill, both press forms, select, hover, both scroll forms, waitFor and wait", async () => {
    const step = (value: ShotStep) => executeSceneStep(page, value, origin, viewport, { kind: "web", url: origin });
    await step({ action: "goto", path: "/base/../form?ready=1#form" });
    expect(page.url()).toBe(origin + "/form?ready=1#form");
    await step({ action: "fill", selector: "#entry", value: "hello" });
    await step({ action: "press", selector: "#entry", key: "End" });
    await step({ action: "press", key: "!" });
    expect(await page.locator("#entry").inputValue()).toBe("hello!");
    await step({ action: "select", selector: "#choice", value: "b" });
    expect(await page.locator("#choice").inputValue()).toBe("b");
    await step({ action: "click", selector: "#button" });
    const box = (await page.locator("#button").boundingBox())!;
    await step({ action: "clickPoint", x: (box.x + box.width / 2) / viewport.width, y: (box.y + box.height / 2) / viewport.height });
    expect(await page.locator("#button").getAttribute("data-count")).toBe("2");
    await step({ action: "hover", selector: "#hover" });
    expect(await page.locator("#hover").getAttribute("data-hovered")).toBe("yes");
    await step({ action: "scroll", selector: "#scroller", y: 120 });
    expect(await page.locator("#scroller").evaluate(element => element.scrollTop)).toBe(120);
    await page.mouse.move(500, 400);
    await step({ action: "scroll", y: 200 });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await step({ action: "waitFor", selector: "#button", state: "visible", timeoutMs: 1000 });
    await step({ action: "waitFor", selector: "#absent", state: "detached", timeoutMs: 1000 });
    await step({ action: "wait", milliseconds: 1 });
  });
});
