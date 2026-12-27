import { describe, expect, it, vi } from "vitest";
import { AssetService } from "../src/server/asset-service.js";
import type { ProjectStore } from "../src/server/project-store.js";
import type { RunStore } from "../src/server/run-store.js";
import type { CaptureEngine } from "../src/server/capture-engine.js";
import type { CaptureSet } from "../src/shared/assets.js";

describe("capture-set promotion replay protection", () => {
  it.each(["partial", "complete"] as const)("refuses review after a %s promotion attempt", async status => {
    const service = new AssetService({} as ProjectStore, {} as RunStore, {} as CaptureEngine);
    const set: CaptureSet = {
      schemaVersion: 1, id: "candidate", projectId: "project", packId: "docs",
      mode: "refresh", startedAt: "2026-10-08T00:00:00Z",
      configurationFingerprint: "a".repeat(64), status: "changed",
      runIds: ["run-1"], promotion: { status, runIds: status === "partial" ? [] : ["run-1"] }
    };
    vi.spyOn(service, "get").mockResolvedValue(set);
    await expect(service.review(set.id)).rejects.toMatchObject({
      code: "PROMOTION_ALREADY_ATTEMPTED", statusCode: 409
    });
    expect(service.get).toHaveBeenCalledOnce();
  });
});
