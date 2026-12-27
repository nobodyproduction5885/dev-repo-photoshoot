import type { BrowserContext, Page } from "playwright";
import type { TargetManifest } from "../shared/types.js";
import { assertTargetOrigin, resolveTargetUrl } from "../shared/security.js";

const guardErrors = new WeakMap<Page, Error>();

// CSP sandbox prevents window.open (including about:blank/blob) and target=_blank
// before a second document can run. Existing CSP headers remain in force.
const TARGET_SANDBOX = "sandbox allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock";

export async function installTargetNavigationGuard(
  context: BrowserContext,
  baseUrl: string,
  target: TargetManifest
): Promise<Page> {
  if (context.pages().length) throw new Error("Install the target navigation guard in a fresh context.");
  const page = await context.newPage();
  context.on("page", popup => {
    void popup.close().catch(error => guardErrors.set(page, new Error(`Popup cleanup failed: ${String(error)}`)));
  });
  try {
    // Playwright route handlers skip redirected requests. Chromium Fetch sees
    // every hop before sending it, so redirects cannot bypass the origin check.
    const session = await context.newCDPSession(page);
    const { frameTree } = await session.send("Page.getFrameTree");
    session.on("Fetch.requestPaused", event => {
      void (async () => {
        const main = event.frameId === frameTree.frame.id;
        if (main) {
          try { assertTargetOrigin(baseUrl, event.request.url, target); }
          catch {
            await session.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" });
            return;
          }
        }
        const redirects = [301, 302, 303, 307, 308].includes(event.responseStatusCode ?? 0)
          && event.responseHeaders?.some(header => header.name.toLowerCase() === "location");
        if (main && event.responseStatusCode !== undefined && !redirects && ![204, 304].includes(event.responseStatusCode)) {
          const body = await session.send("Fetch.getResponseBody", { requestId: event.requestId });
          await session.send("Fetch.fulfillRequest", {
            requestId: event.requestId,
            responseCode: event.responseStatusCode,
            body: body.base64Encoded ? body.body : Buffer.from(body.body).toString("base64"),
            responsePhrase: event.responseStatusText,
            responseHeaders: [
              ...(event.responseHeaders ?? []).filter(header => !["content-encoding", "content-length", "transfer-encoding"].includes(header.name.toLowerCase())),
              { name: "Content-Security-Policy", value: TARGET_SANDBOX }
            ]
          });
        } else {
          await session.send("Fetch.continueRequest", { requestId: event.requestId, ...(event.responseStatusCode === undefined ? { interceptResponse: true } : {}) });
        }
      })().catch(error => {
        if (page.isClosed()) return;
        guardErrors.set(page, new Error(`Navigation guard failed: ${String(error)}`));
        void page.close().catch(() => undefined);
      });
    });
    await session.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] });
  } catch (error) {
    await page.close();
    throw error;
  }
  return page;
}

export function assertPageTargetOrigin(page: Page, baseUrl: string, target: TargetManifest): URL {
  const error = guardErrors.get(page);
  if (error) throw error;
  return assertTargetOrigin(baseUrl, page.url(), target);
}

export function trustedTargetRoute(baseUrl: string, route: string, target: TargetManifest): string {
  return resolveTargetUrl(baseUrl, route, target).toString();
}
