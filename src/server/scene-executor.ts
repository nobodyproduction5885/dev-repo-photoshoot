import type { Page } from "playwright";
import type { ShotStep, TargetManifest, Viewport } from "../shared/types.js";
import { assertPageTargetOrigin, trustedTargetRoute } from "./browser-security.js";

export async function executeSceneStep(
  page: Page,
  step: ShotStep,
  baseUrl: string,
  viewport: Viewport,
  target: TargetManifest
): Promise<void> {
  switch (step.action) {
    case "goto":
      await page.goto(trustedTargetRoute(baseUrl, step.path, target), { waitUntil: "domcontentloaded" });
      break;
    case "click":
      await page.locator(step.selector).click();
      break;
    case "clickPoint":
      await page.mouse.click(step.x * viewport.width, step.y * viewport.height);
      break;
    case "fill":
      await page.locator(step.selector).fill(step.value);
      break;
    case "press":
      if (step.selector) await page.locator(step.selector).press(step.key);
      else await page.keyboard.press(step.key);
      break;
    case "select":
      await page.locator(step.selector).selectOption(step.value);
      break;
    case "hover":
      await page.locator(step.selector).hover();
      break;
    case "scroll":
      if (step.selector) {
        await page.locator(step.selector).evaluate((element, value) => {
          const data = value as { x: number; y: number };
          element.scrollBy(data.x, data.y);
        }, { x: step.x ?? 0, y: step.y });
      } else {
        await page.mouse.wheel(step.x ?? 0, step.y);
      }
      break;
    case "waitFor":
      await page.locator(step.selector).waitFor({
        state: step.state ?? "visible",
        timeout: step.timeoutMs ?? 30000
      });
      break;
    case "wait":
      await page.waitForTimeout(step.milliseconds);
      break;
  }

  assertPageTargetOrigin(page, baseUrl, target);
}
