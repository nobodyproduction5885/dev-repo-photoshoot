import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { createPlaywrightCheckpointSession } from "../src/playwright.js";

const transport = vi.hoisted(() => ({ call: vi.fn(), connect: vi.fn() }));
vi.mock("../src/client/authority.js", () => ({ call: transport.call, connectAuthority: transport.connect }));
const context = { deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "light", reducedMotion: true };
const endpoint = { instanceId: "pinned-instance" };
function fixture() {
  const page = { url: vi.fn(() => "http://127.0.0.1:8000/test"), viewportSize: vi.fn(() => ({ width: 800, height: 600 })),
    evaluate: vi.fn(async () => ({ ...context })), screenshot: vi.fn(async () => Buffer.from("same pixels")),
    on: vi.fn(), off: vi.fn(), locator: vi.fn(() => ({})), goto: vi.fn(), setViewportSize: vi.fn(), close: vi.fn() };
  transport.call.mockImplementation(async (operation: string) => {
    if (operation === "checkpoints.web.start") return { sourceOrigin: "http://127.0.0.1:8000" };
    if (operation === "checkpoints.web.prepare") return { schemaVersion: 1, evidenceSource: "authorized-test-owned-page", sessionId: "session", projectId: "project", checkpoint: "ready", shotId: "shot",
      sourceOrigin: "http://127.0.0.1:8000", expiresAt: new Date(Date.now() + 60000).toISOString(), stableForMs: 0,
      preparationId: "prepared", recipeFingerprint: "a".repeat(64), viewport: { width: 800, height: 600 }, frame: { kind: "viewport" }, checks: [], maskSelectors: ['input[type="password"]'] };
    if (operation === "checkpoints.web.capture") return { outcome: "same" };
    return { stopped: true };
  });
  return page;
}
beforeEach(() => { transport.call.mockReset(); transport.connect.mockReset().mockResolvedValue(endpoint); });
describe("test-owned Playwright checkpoint ownership", () => {
  it("leaves animations, navigation and browser ownership with the caller", async () => {
    const page = fixture();
    const session = await createPlaywrightCheckpointSession(page as unknown as Page, { projectId: "project", sessionId: "session", privacyAcknowledged: true });
    await session.capture("ready", "shot");
    expect(page.screenshot).toHaveBeenCalled();
    for (const args of page.screenshot.mock.calls as unknown as Array<[Record<string, unknown>]>) expect(args[0]).toMatchObject({ animations: "allow", fullPage: false, scale: "css" });
    expect(page.goto).not.toHaveBeenCalled(); expect(page.setViewportSize).not.toHaveBeenCalled();
    await session.close(); expect(page.close).not.toHaveBeenCalled();
    expect(transport.call.mock.calls.every(args => args[2] === endpoint)).toBe(true);
  });
  it("refuses a changed page context rather than submitting mismatched facts", async () => {
    const page = fixture();
    page.evaluate.mockResolvedValueOnce({ ...context }).mockResolvedValueOnce({ ...context, locale: "fr-FR" });
    const session = await createPlaywrightCheckpointSession(page as unknown as Page, { projectId: "project", sessionId: "session", privacyAcknowledged: true });
    await expect(session.capture("ready", "shot")).rejects.toThrow(/CHECKPOINT_CONTEXT_CHANGED/);
    expect(transport.call.mock.calls.some(args => args[0] === "checkpoints.web.capture")).toBe(false);
    await session.close();
  });
  it("does not report a session closed when the stop operation failed", async () => {
    const page = fixture();
    const session = await createPlaywrightCheckpointSession(page as unknown as Page, { projectId: "project", sessionId: "session", privacyAcknowledged: true });
    transport.call.mockRejectedValueOnce(new Error("stop unavailable"));
    await expect(session.close()).rejects.toThrow("stop unavailable");
    expect(page.off).not.toHaveBeenCalled();
    transport.call.mockResolvedValueOnce({ stopped: true });
    await session.close(); expect(page.off).toHaveBeenCalledTimes(2);
  });
});
