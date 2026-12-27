import { describe, expect, it, vi } from "vitest";
import { createAuthoritySession, type AuthorityEndpoint } from "../src/client/authority.js";
const endpoint = { schemaVersion: 1, kind: "repo-photoshoot.authority", instanceId: "ffcf603d-507a-4e56-a78c-f949a1696d14", pid: 1, startedAt: "2026-10-07T00:00:00Z", origin: "http://127.0.0.1:8000", token: "a".repeat(64) } as AuthorityEndpoint;
describe("long-lived client authority pinning", () => {
  it("resolves once for simultaneous and subsequent operations", async () => {
    const resolve = vi.fn(async () => endpoint), connection = createAuthoritySession(resolve);
    const [a, b] = await Promise.all([connection(), connection()]);
    expect(a).toBe(endpoint); expect(b).toBe(endpoint); expect(await connection()).toBe(endpoint); expect(resolve).toHaveBeenCalledTimes(1);
  });
  it("does not silently retry a failed authority initialization", async () => {
    const resolve = vi.fn(async () => { throw new Error("uncertain owner"); }), connection = createAuthoritySession(resolve);
    await expect(connection()).rejects.toThrow("uncertain owner"); await expect(connection()).rejects.toThrow("uncertain owner"); expect(resolve).toHaveBeenCalledTimes(1);
  });
});
