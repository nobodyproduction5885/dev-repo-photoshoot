import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckpointService } from "../src/server/checkpoint-service.js";
import type { ProjectStore } from "../src/server/project-store.js";
import type { CaptureEngine } from "../src/server/capture-engine.js";
import type { LoadedProject, RunReport } from "../src/shared/types.js";
const sessions: CheckpointService[] = [];
afterEach(() => { sessions.splice(0).forEach(service => service.close()); });
function fixture() {
  const project = { root: "C:/qa/consumer", manifest: { id: "native", target: { kind: "windows", selector: { executable: "fixture.exe", windowClass: "Fixture" } } }, shots: [{ id: "before" }] } as unknown as LoadedProject;
  let finish!: (value: RunReport) => void;
  const run = vi.fn(() => new Promise<RunReport>(resolve => { finish = resolve; }));
  const service = new CheckpointService({ get: async () => project } as unknown as ProjectStore, { runShot: run } as unknown as CaptureEngine);
  sessions.push(service);
  return { service, project, run, finish: () => finish({ id: "one", status: "passed" } as RunReport) };
}
describe("native checkpoint session serialization", () => {
  it("reserves a caller session before asynchronous project resolution", async () => {
    const f = fixture();
    const results = await Promise.allSettled([f.service.start({ sessionId: "one", projectId: "native", targetMode: "native-reviewed-window" }), f.service.start({ sessionId: "one", projectId: "native", targetMode: "native-reviewed-window" })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  });
  it("rejects overlapping capture/stop and returns a unique sequence", async () => {
    const f = fixture(); await f.service.start({ sessionId: "one", projectId: "native", targetMode: "native-reviewed-window" });
    const first = f.service.captureCheckpoint("one", { checkpoint: "a", shotId: "before" });
    await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(1));
    await expect(f.service.captureCheckpoint("one", { checkpoint: "b", shotId: "before" })).rejects.toThrow(/in progress/);
    expect(() => f.service.stop("one")).toThrow(/running checkpoint/);
    f.finish(); expect(await first).toMatchObject({ sequence: 1 });
    expect(f.service.stop("one")).toMatchObject({ stopped: true, checkpointsCaptured: 1 });
  });
  it("refuses reusing a session after the registered target/root changes", async () => {
    const f = fixture(); await f.service.start({ sessionId: "one", projectId: "native", targetMode: "native-reviewed-window" });
    f.project.root = "C:/other";
    await expect(f.service.captureCheckpoint("one", { checkpoint: "a", shotId: "before" })).rejects.toThrow(/binding changed/);
    expect(f.run).not.toHaveBeenCalled();
  });
});
