import { randomUUID, createHash } from "node:crypto";
import type { Page, ConsoleMessage } from "playwright";
import { call, connectAuthority } from "./client/authority.js";
import { MAX_CHECKPOINT_BYTES, type PageCheckpointPlan, type WebCheckpointFrame } from "./shared/web-checkpoints.js";
import type { RunReport } from "./shared/types.js";

export interface PlaywrightCheckpointResult {
  schemaVersion: 1; sessionId: string; projectId: string; checkpoint: string; sequence: number;
  targetMode: "test-owned-page"; evidenceSource: "authorized-test-owned-page";
  outcome: "same" | "changed" | "unbaselined" | "failed"; report: RunReport;
}
export interface PlaywrightCheckpointOptions { projectId: string; sessionId?: string; privacyAcknowledged: true; }
export interface PlaywrightCheckpointSession {
  readonly sessionId: string;
  capture(checkpoint: string, shotId: string): Promise<PlaywrightCheckpointResult>;
  close(): Promise<void>;
}
function requireOrigin(page: Page, origin: string) {
  const url = new URL(page.url());
  if (url.username || url.password || url.origin !== origin) throw new Error("CHECKPOINT_ORIGIN_CHANGED: page left the reviewed project origin.");
}
function digest(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }

/** A test-owned page is observed, not driven. In particular, never disable its
 * animations: Playwright can fast-forward transitions and fire application event
 * handlers. The caller owns reaching a stable state; this adapter only waits. */
export async function createPlaywrightCheckpointSession(page: Page, options: PlaywrightCheckpointOptions): Promise<PlaywrightCheckpointSession> {
  if (options.privacyAcknowledged !== true) throw new Error("Explicit capture/privacy acknowledgement required.");
  const endpoint = await connectAuthority(), sessionId = options.sessionId ?? randomUUID();
  const started = await call<{ sourceOrigin: string }>("checkpoints.web.start", { sessionId, projectId: options.projectId, privacyAcknowledged: true }, endpoint);
  let busy = false, closed = false, consoleError = false;
  const onConsole = (message: ConsoleMessage) => { if (message.type() === "error") consoleError = true; };
  const onError = () => { consoleError = true; };
  const detach = () => { page.off("console", onConsole); page.off("pageerror", onError); };
  page.on("console", onConsole); page.on("pageerror", onError);
  try { requireOrigin(page, started.sourceOrigin); }
  catch (error) {
    detach();
    try { await call("checkpoints.web.stop", { sessionId }, endpoint); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Checkpoint startup failed and session cleanup also failed."); }
    throw error;
  }
  return {
    sessionId,
    async capture(checkpoint, shotId) {
      if (closed) throw new Error("Checkpoint session is closed.");
      if (busy) throw new Error("Wait for the previous checkpoint before starting another.");
      busy = true;
      try {
        const plan = await call<PageCheckpointPlan>("checkpoints.web.prepare", { sessionId, checkpoint, shotId }, endpoint);
        const expiresAt = Date.parse(plan.expiresAt);
        if (plan.schemaVersion !== 1 || plan.evidenceSource !== "authorized-test-owned-page" ||
            plan.sessionId !== sessionId || plan.projectId !== options.projectId || plan.shotId !== shotId ||
            plan.checkpoint !== checkpoint || plan.sourceOrigin !== started.sourceOrigin ||
            !Number.isFinite(expiresAt) || expiresAt <= Date.now() ||
            !Number.isInteger(plan.stableForMs) || plan.stableForMs < 0 || plan.stableForMs > 10000 ||
            !Array.isArray(plan.checks) || plan.checks.length > 256 ||
            !Array.isArray(plan.maskSelectors) || plan.maskSelectors.length > 256 ||
            plan.maskSelectors.some(selector => typeof selector !== "string")) {
          throw new Error("Invalid checkpoint preparation response.");
        }
        const requirePage = () => {
          requireOrigin(page, plan.sourceOrigin);
          const viewport = page.viewportSize();
          if (!viewport || viewport.width !== plan.viewport.width || viewport.height !== plan.viewport.height) {
            throw new Error("CHECKPOINT_VIEWPORT_CHANGED: configure the test-owned page to match the reviewed shot; Photoshoot never resizes it.");
          }
          if (Date.now() >= expiresAt) throw new Error("Checkpoint preparation expired; prepare again without replaying the test's actions.");
          return viewport;
        };
        const contextFacts = async () => {
          requirePage();
          const facts = await page.evaluate(() => ({ deviceScaleFactor: window.devicePixelRatio, locale: navigator.language, timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
            colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" as const : "light" as const, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches }));
          requirePage();
          return facts;
        };
        const context = await contextFacts();
        const snapshot = async () => {
          requirePage();
          const bytes = await page.screenshot({ type: "png", fullPage: false, animations: "allow", caret: "hide", scale: "css",
            mask: plan.maskSelectors.map(selector => page.locator(selector)), timeout: Math.max(1, Math.min(15000, expiresAt - Date.now())) });
          requirePage();
          if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint PNG exceeds the bounded upload size.");
          return bytes;
        };
        let bytes = await snapshot(), previous = digest(bytes), stableSince = Date.now();
        const deadline = Math.min(expiresAt, Date.now() + Math.max(5000, plan.stableForMs * 4));
        while (Date.now() - stableSince < plan.stableForMs) {
          if (Date.now() >= deadline) throw new Error("Test-owned page did not become visually stable; settle it in the external test before retrying.");
          await new Promise(resolve => setTimeout(resolve, 100));
          bytes = await snapshot(); const current = digest(bytes);
          if (current !== previous) { stableSince = Date.now(); previous = current; }
        }
        const checks: WebCheckpointFrame["checks"] = [];
        for (const check of plan.checks) {
          requirePage();
          let passed: boolean;
          if (check.kind === "requiredText" || check.kind === "forbiddenText") {
            // Only a rule boolean crosses the page boundary, never the full text.
            const contains = await page.evaluate(text => (document.body?.innerText ?? "").includes(text), check.value ?? "");
            passed = check.kind === "requiredText" ? contains : !contains;
          } else if (check.kind === "requiredSelector" || check.kind === "forbiddenSelector") {
            const count = await page.locator(check.value ?? "").count();
            passed = check.kind === "requiredSelector" ? count > 0 : count === 0;
          } else if (check.kind === "horizontalOverflow") passed = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
          else if (check.kind === "console") passed = !consoleError;
          else throw new Error("Unsupported prepared checkpoint rule.");
          checks.push({ id: check.id, passed });
        }
        const anchor = plan.frame.kind === "anchor" ? await page.locator(plan.frame.selector).first().boundingBox() : undefined;
        const final = await snapshot();
        if (digest(final) !== digest(bytes)) throw new Error("Page changed while collecting checkpoint facts; request a fresh checkpoint.");
        if (JSON.stringify(await contextFacts()) !== JSON.stringify(context)) throw new Error("CHECKPOINT_CONTEXT_CHANGED: page context changed while capturing.");
        const viewport = requirePage();
        return await call<PlaywrightCheckpointResult>("checkpoints.web.capture", { sessionId, preparationId: plan.preparationId, recipeFingerprint: plan.recipeFingerprint,
          sourceOrigin: plan.sourceOrigin, viewport, context, checks, ...(anchor === undefined ? {} : { anchor }), pngBase64: final.toString("base64") }, endpoint);
      } finally { busy = false; }
    },
    async close() {
      if (closed) return;
      if (busy) throw new Error("Wait for the running capture before closing its checkpoint session.");
      busy = true;
      try {
        await call("checkpoints.web.stop", { sessionId }, endpoint);
        closed = true; detach();
      } finally { busy = false; }
    }
  };
}
