import { chromium, type Browser, type Page } from "playwright";
import type { LoadedProject, SceneManifest, Viewport } from "../shared/types.js";
import { assertPageTargetOrigin, installTargetNavigationGuard, trustedTargetRoute } from "./browser-security.js";

export function launchSceneBrowser(): Promise<Browser> {
  return chromium.launch({
    headless: true,
    args: ["--no-proxy-server", "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-dev-shm-usage", "--disable-features=Translate,BackForwardCache", "--disable-sync", "--metrics-recording-only", "--no-first-run"],
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1", HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "" }
  });
}

export async function createScenePage(browser: Browser, project: LoadedProject, scene: SceneManifest, viewport: Viewport, baseUrl: string): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
    colorScheme: scene.colorScheme ?? project.manifest.defaults?.colorScheme ?? "light",
    reducedMotion: scene.reducedMotion === false ? "no-preference" : "reduce",
    locale: scene.locale ?? project.manifest.defaults?.locale ?? "en-US",
    timezoneId: scene.timezoneId ?? project.manifest.defaults?.timezoneId ?? "America/Chicago",
    serviceWorkers: "block",
    acceptDownloads: false
  });
  // Chromium gates loopback WebSockets (used by Streamlit). Grant only to the
  // reviewed loopback document origin, never globally or to remote targets.
  const origin = new URL(baseUrl);
  if (["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) {
    await context.grantPermissions(["local-network-access"], { origin: origin.origin });
  }
  return installTargetNavigationGuard(context, baseUrl, project.manifest.target);
}

export async function prepareScenePage(page: Page, project: LoadedProject, scene: SceneManifest, baseUrl: string): Promise<void> {
  await page.goto(trustedTargetRoute(baseUrl, scene.path, project.manifest.target), { waitUntil: "domcontentloaded", timeout: 45000 });
  assertPageTargetOrigin(page, baseUrl, project.manifest.target);
  if (!scene.adapter?.scene) return;
  const timeout = scene.adapter.readyTimeoutMs ?? 30000;
  await page.evaluate(async (sceneId) => {
    const bridge = (window as typeof window & {
      __REPO_PHOTOSHOOT__?: { prepare?: (value: string) => void | Promise<void>; isReady?: () => boolean | Promise<boolean> };
    }).__REPO_PHOTOSHOOT__;
    if (!bridge?.prepare) throw new Error("Scene requests the Repo Photoshoot adapter, but the target did not expose window.__REPO_PHOTOSHOOT__.prepare().");
    await bridge.prepare(sceneId);
  }, scene.adapter.scene);
  await page.waitForFunction(async () => {
    const bridge = (window as typeof window & { __REPO_PHOTOSHOOT__?: { isReady?: () => boolean | Promise<boolean> } }).__REPO_PHOTOSHOOT__;
    return bridge?.isReady ? await bridge.isReady() : true;
  }, undefined, { timeout });
  assertPageTargetOrigin(page, baseUrl, project.manifest.target);
}
