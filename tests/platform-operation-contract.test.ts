import { describe, it, expect } from "vitest";
import { endpointSchema, publicEndpoint } from "../src/client/authority.js";
import { isOperation, operationSchemas, operationCatalogue } from "../src/shared/operations.js";

describe("shared authority contract", () => {
  it("rejects remote service addresses and extra credentials", () => {
    expect(() => endpointSchema.parse({ schemaVersion: 1, kind: "repo-photoshoot.authority", instanceId: "13255c62-df2e-4db7-812f-2127c770a328", pid: 10, startedAt: "2026-10-07", origin: "https://example.com", token: "a".repeat(64) })).toThrow();
  });
  it("publishes capabilities without accepting arbitrary operations", () => {
    expect(isOperation("constructor")).toBe(false);
    expect(isOperation("exec")).toBe(false);
    expect(operationCatalogue().some(item => item.name === "native.action.execute")).toBe(true);
  });
  it("requires separate explicit baseline approval", () => {
    expect(() => operationSchemas["runs.approve"].parse({ runId: "r1" })).toThrow();
    expect(() => operationSchemas["run.shot"].parse({ projectId: "p1", shotId: "s1", approve: true })).toThrow();
  });
  it("does not disclose the local credential in service status", () => {
    const value = endpointSchema.parse({ schemaVersion: 1, kind: "repo-photoshoot.authority", instanceId: "13255c62-df2e-4db7-812f-2127c770a328", pid: 10, startedAt: "2026-10-07", origin: "http://127.0.0.1:5190", token: "a".repeat(64) });
    expect(publicEndpoint(value)).not.toHaveProperty("token");
  });
});
