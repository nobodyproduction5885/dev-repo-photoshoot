import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

function rule(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `Missing CSS selector: ${selector}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open + 1);
  expect(css.slice(start, open).trim()).toBe(selector);
  expect(close, `Missing closing brace for ${selector}`).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

function pixels(body: string, property: string): number {
  const value = new RegExp(`(?:^|;)\\s*${property}:\\s*([0-9]+)px(?:;|$)`).exec(body)?.[1];
  expect(value, `Missing pixel declaration: ${property}`).toBeDefined();
  return Number(value);
}

function layer(body: string): number {
  const value = /(?:^|;)\s*z-index:\s*([0-9]+)(?:;|$)/.exec(body)?.[1];
  expect(value, "Missing numeric z-index").toBeDefined();
  return Number(value);
}

describe("Studio floating launcher layout", () => {
  it("keeps the Visual assets launcher above Point Studio and its dialog above both", async () => {
    const [assets, points] = await Promise.all([
      fs.readFile("src/assets-workspace.css", "utf8"),
      fs.readFile("src/point-studio.css", "utf8")
    ]);
    const assetLauncher = rule(assets, ".photoshoot-assets-launcher");
    const pointLauncher = rule(points, ".point-studio-launcher");
    const dialog = rule(assets, ".photoshoot-assets-overlay");

    expect(pixels(assetLauncher, "bottom")).toBeGreaterThanOrEqual(
      pixels(pointLauncher, "bottom") + pixels(pointLauncher, "min-height") + 12
    );
    expect(layer(dialog)).toBeGreaterThan(layer(pointLauncher));
    expect(layer(dialog)).toBeGreaterThan(layer(assetLauncher));
  });

  it("qualifies both packaged launcher clickability and modal foreground coverage without forced clicks", async () => {
    const qa = await fs.readFile("scripts/qa-roadmap-package.mjs", "utf8");
    expect(qa).toContain('document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)');
    expect(qa).toContain('launchers-before-assets.png');
    expect(qa).toContain('a.bottom <= p.top - 12');
    expect(qa).toContain('document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)');
    expect(qa).toContain('getByRole("button", { name: "Visual assets", exact: true }).click({ timeout: 15000 })');
    expect(qa).not.toContain("force: true");
  });

  it("waits for lazily loaded workspace controls instead of one-shot visibility", async () => {
    const [app, workspace, qa] = await Promise.all([
      fs.readFile("src/App.tsx", "utf8"),
      fs.readFile("src/components/AssetsWorkspace.tsx", "utf8"),
      fs.readFile("scripts/qa-roadmap-package.mjs", "utf8")
    ]);
    expect(app).toContain('lazy(() => import("./components/AssetsWorkspace"))');
    expect(workspace).toContain(">Verify without approval</button>");
    expect(qa).toContain('assetDialog.getByRole("button", { name: "Verify without approval", exact: true })');
    expect(qa).toContain('verifyButton.waitFor({ state: "visible", timeout: 30000 })');
    expect(qa).toContain('asset-workspace-readiness.json');
    expect(qa).toContain('check("asset workspace loads in packaged Studio", await verifyButton.isVisible())');
    expect(qa).not.toContain('() => page.getByRole("button", { name: "Verify without approval", exact: true }).isVisible()');
  });
});
