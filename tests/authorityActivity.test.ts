import { describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { createApiApp, authorityBusy } from "../src/server/api.js";
import { hasAuthorityWork, withAuthorityWork } from "../src/server/authority-activity.js";
import type { Services } from "../src/server/services.js";
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const options = { apiToken: "test-token", authority: { instanceId: "test-instance", startedAt: "2026-10-07T00:00:00Z" } };
const headers = { "content-type": "application/json", authorization: "Bearer test-token", "x-photoshoot-instance": "test-instance" };
async function listen(app: ReturnType<typeof createApiApp>) {
  const server: Server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing listener.");
  return { server, origin: `http://127.0.0.1:${address.port}`, close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); } };
}
describe("shared authority admission and drain", () => {
  it("counts nested work until completion and releases counts on failure", async () => {
    const owner = {}, work = deferred<void>();
    const pending = withAuthorityWork(owner, () => work.promise);
    expect(hasAuthorityWork(owner)).toBe(true);
    await expect(withAuthorityWork(owner, () => { throw new Error("failed"); })).rejects.toThrow("failed");
    expect(hasAuthorityWork(owner)).toBe(true); work.resolve(); await pending;
    expect(hasAuthorityWork(owner)).toBe(false);
  });
  it.each(["rest", "named"])("refuses stop while %s recorder work is pending", async surface => {
    const entered = deferred<void>(), work = deferred<unknown>();
    const idle = { isBusy: () => false };
    const services = { capture: idle, runs: idle, assets: idle, checkpoints: idle, webCheckpoints: idle,
      recording: { replay: async () => { entered.resolve(); return work.promise; } } } as unknown as Services;
    const stop = vi.fn();
    const host = await listen(createApiApp(services, { ...options, requestShutdown: stop }));
    const route = surface === "rest" ? "/api/recordings/session/replay" : "/api/platform/invoke/recording.replay";
    const body = surface === "rest" ? { sequenceRevision: 1 } : { sessionId: "session", input: { sequenceRevision: 1 } };
    const abort = new AbortController();
    const pending = fetch(host.origin + route, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal }).catch(() => undefined);
    try {
      await entered.promise; abort.abort(); await pending;
      expect(authorityBusy(services)).toBe(true);
      const refusal = await fetch(host.origin + "/api/platform/stop", { method: "POST", headers, body: JSON.stringify({ instanceId: "test-instance", confirmed: true }) });
      expect(refusal.status).toBe(409); expect(stop).not.toHaveBeenCalled();
      work.resolve({ replayed: true });
      await vi.waitFor(() => expect(authorityBusy(services)).toBe(false));
    } finally { work.resolve({ replayed: true }); await host.close(); }
  });
  it.each(["recording", "native", "web checkpoint", "native checkpoint"] as const)(
    "refuses explicit shutdown while an idle %s session still owns state", async kind => {
      const idle = { isBusy: () => false };
      const services = {
        capture: { ...idle, windows: { hasActiveReviews: () => kind === "native" } },
        runs: idle, assets: idle,
        checkpoints: { ...idle, hasActiveSessions: () => kind === "native checkpoint" },
        webCheckpoints: { ...idle, hasActiveSessions: () => kind === "web checkpoint" },
        recording: { hasActiveSessions: () => kind === "recording" }
      } as unknown as Services;
      const stop = vi.fn(), host = await listen(createApiApp(services, { ...options, requestShutdown: stop }));
      try {
        const response = await fetch(host.origin + "/api/platform/stop", {
          method: "POST", headers, body: JSON.stringify({ instanceId: "test-instance", confirmed: true })
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "AUTHORITY_BUSY" });
        expect(stop).not.toHaveBeenCalled();
      } finally { await host.close(); }
    }
  );

  it("rejects stale instance identity on ordinary REST as well as named operations", async () => {
    const host = await listen(createApiApp({} as Services, options));
    try {
      const result = await fetch(host.origin + "/api/health", { headers: { ...headers, "x-photoshoot-instance": "old-instance" } });
      expect(result.status).toBe(409); expect(await result.json()).toMatchObject({ code: "AUTHORITY_CHANGED" });
    } finally { await host.close(); }
  });
});
