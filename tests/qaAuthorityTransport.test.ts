import { describe, expect, it, vi } from "vitest";
import { authenticatedQaFetch, withQaAuthority } from "../scripts/qa-authority-transport.mjs";
const endpoint = { origin: "http://127.0.0.1:5199", token: "a".repeat(64), instanceId: "qa-instance" };
describe("QA authority transport", () => {
  it("authenticates only the exact reviewed local API and blocks redirects", async () => {
    const original = vi.fn(async () => new Response("{}"));
    const request = authenticatedQaFetch(endpoint, original as typeof fetch);
    await request(endpoint.origin + "/api/native/support", { method: "GET" });
    const options = original.mock.calls[0] as unknown as [unknown, RequestInit];
    expect(new Headers(options[1].headers).get("authorization")).toBe("Bearer " + endpoint.token);
    expect(new Headers(options[1].headers).get("x-photoshoot-instance")).toBe(endpoint.instanceId);
    expect(options[1].redirect).toBe("error");
    await request("https://example.com/", { method: "GET" });
    const foreign = original.mock.calls[1] as unknown as [unknown, RequestInit];
    expect(new Headers(foreign[1].headers).has("authorization")).toBe(false);
  });
  it("restores the original transport after a QA failure", async () => {
    const original = globalThis.fetch;
    await expect(withQaAuthority(endpoint, async () => { throw new Error("fixture failure"); })).rejects.toThrow("fixture failure");
    expect(globalThis.fetch).toBe(original);
  });
  it("refuses a non-loopback authority rather than leaking the token", () => {
    expect(() => authenticatedQaFetch({ ...endpoint, origin: "https://example.com" })).toThrow(/Invalid/);
  });
});
