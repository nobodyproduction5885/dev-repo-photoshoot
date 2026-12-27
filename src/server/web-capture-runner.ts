import crypto from "node:crypto";
import type { Browser, Page } from "playwright";
import type { CaptureRunner, RunnerCaptureContext, RunnerCaptureResult } from "./capture-runner.js";
import type { FrameSpec, SceneManifest, ShotManifest, ValidationResult, Viewport } from "../shared/types.js";
import { clampPixelRect, fallbackFrame, fitAspectRatio, type PixelRect } from "../shared/frame.js";
import { startTarget, type RunningTarget } from "./target-process.js";
import { assertPageTargetOrigin, trustedTargetRoute } from "./browser-security.js";
import { executeSceneStep } from "./scene-executor.js";
import { createScenePage, launchSceneBrowser, prepareScenePage } from "./scene-runtime.js";

async function installCaptureStyles(page: Page, scene: SceneManifest): Promise<void> {
  const hiddenRules = (scene.hideSelectors ?? [])
    .map((selector) => `${selector}{visibility:hidden!important}`)
    .join("\n");

  await page.addStyleTag({
    content: `
      *,*::before,*::after{
        animation-delay:0s!important;
        animation-duration:0s!important;
        transition-delay:0s!important;
        transition-duration:0s!important;
        caret-color:transparent!important;
      }
      html{scroll-behavior:auto!important}
      ${hiddenRules}
    `
  }).catch(() => undefined);
}

async function waitForVisualStability(page: Page, stableForMs: number): Promise<void> {
  if (stableForMs <= 0) return;
  const deadline = Date.now() + Math.max(stableForMs * 4, 5000);
  let stableSince = Date.now();
  let previous = "";

  while (Date.now() < deadline) {
    const buffer = await page.screenshot({ animations: "disabled", scale: "css" });
    const digest = crypto.createHash("sha1").update(buffer).digest("hex");
    if (digest === previous) {
      if (Date.now() - stableSince >= stableForMs) return;
    } else {
      previous = digest;
      stableSince = Date.now();
    }
    await page.waitForTimeout(Math.min(175, Math.max(50, Math.floor(stableForMs / 3))));
  }
  throw new Error(`The target did not remain visually stable for ${stableForMs}ms.`);
}

async function validatePage(page: Page, shot: ShotManifest, consoleErrors: string[]): Promise<ValidationResult> {
  const checks: ValidationResult["checks"] = [];
  const bodyText = await page.locator("body").innerText().catch(() => "");

  for (const text of shot.validation.requiredText ?? []) {
    checks.push({
      kind: "requiredText",
      label: `Contains “${text}”`,
      passed: bodyText.includes(text)
    });
  }

  for (const text of shot.validation.forbiddenText ?? []) {
    checks.push({
      kind: "forbiddenText",
      label: `Does not contain “${text}”`,
      passed: !bodyText.includes(text)
    });
  }

  for (const selector of shot.validation.requiredSelectors ?? []) {
    const count = await page.locator(selector).count().catch(() => 0);
    checks.push({
      kind: "requiredSelector",
      label: `${selector} exists`,
      passed: count > 0,
      detail: `${count} match${count === 1 ? "" : "es"}`
    });
  }

  for (const selector of shot.validation.forbiddenSelectors ?? []) {
    const count = await page.locator(selector).count().catch(() => 0);
    checks.push({
      kind: "forbiddenSelector",
      label: `${selector} is absent`,
      passed: count === 0,
      detail: `${count} match${count === 1 ? "" : "es"}`
    });
  }

  if (shot.validation.noHorizontalOverflow) {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    checks.push({
      kind: "horizontalOverflow",
      label: "No horizontal overflow",
      passed: !overflow
    });
  }

  if (shot.validation.failOnConsoleError) {
    checks.push({
      kind: "console",
      label: "No browser console errors",
      passed: consoleErrors.length === 0,
      detail: consoleErrors.slice(0, 5).join("\n") || undefined
    });
  }

  return {
    passed: checks.every((check) => check.passed),
    checks
  };
}

async function resolveFrame(page: Page, frame: FrameSpec, viewport: Viewport): Promise<PixelRect> {
  if (frame.kind !== "anchor") return fallbackFrame(frame, viewport);

  const locator = page.locator(frame.selector).first();
  const box = await locator.boundingBox().catch(() => null);
  if (!box) return fallbackFrame(frame, viewport);

  const padded = {
    x: box.x - frame.padding.left,
    y: box.y - frame.padding.top,
    width: box.width + frame.padding.left + frame.padding.right,
    height: box.height + frame.padding.top + frame.padding.bottom
  };
  return fitAspectRatio(clampPixelRect(padded, viewport), frame.aspectRatio, viewport);
}

export class WebCaptureRunner implements CaptureRunner {
  readonly kind = "web" as const;

  private browser?: Browser;
  private target?: RunningTarget;
  private source = "";
  private framePixels?: PixelRect;
  private validation?: ValidationResult;

  currentCapture(): Partial<RunnerCaptureResult> {
    return {
      ...(this.source ? { source: this.source } : {}),
      ...(this.framePixels ? { framePixels: this.framePixels } : {}),
      ...(this.validation ? { validation: this.validation } : {})
    };
  }

  async capture(context: RunnerCaptureContext): Promise<RunnerCaptureResult> {
    const { project, scene, shot, rawPath } = context;
    this.source = "";
    this.framePixels = undefined;
    this.validation = undefined;

    const target = await startTarget(project);
    this.target = target;
    this.source = trustedTargetRoute(target.url, scene.path, project.manifest.target);

    const browser = await launchSceneBrowser();
    this.browser = browser;
    const page = await createScenePage(browser, project, scene, shot.viewport, target.url);
    const consoleErrors: string[] = [];

    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await prepareScenePage(page, project, scene, target.url);
    for (const step of scene.steps) {
      await executeSceneStep(page, step, target.url, shot.viewport, project.manifest.target);
    }

    await installCaptureStyles(page, scene);
    await waitForVisualStability(page, shot.validation.stableForMs ?? 500);

    const validation = await validatePage(page, shot, consoleErrors);
    const framePixels = await resolveFrame(page, shot.frame, shot.viewport);
    this.validation = validation;
    this.framePixels = framePixels;

    assertPageTargetOrigin(page, target.url, project.manifest.target);
    await page.screenshot({
      path: rawPath,
      animations: "disabled",
      scale: "css"
    });

    this.source = page.url();
    return { source: this.source, framePixels, validation };
  }

  async stop(): Promise<void> {
    const cleanupErrors: string[] = [];

    if (this.browser) {
      try {
        await this.browser.close();
      } catch (error) {
        cleanupErrors.push(
          `Browser cleanup failed: ${error instanceof Error ? error.message : String(error)}`
        );
      } finally {
        this.browser = undefined;
      }
    }

    if (this.target) {
      try {
        await this.target.stop();
      } catch (error) {
        cleanupErrors.push(
          `Target cleanup failed: ${error instanceof Error ? error.message : String(error)}`
        );
      } finally {
        this.target = undefined;
      }
    }

    if (cleanupErrors.length) {
      throw new Error(cleanupErrors.join("\n"));
    }
  }
}
