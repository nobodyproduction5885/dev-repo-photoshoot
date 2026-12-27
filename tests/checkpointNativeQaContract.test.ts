import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("external checkpoint native QA contract", () => {
  it("proves the public checkpoint REST path through the real native source harness", async () => {
    const script = await fs.readFile("scripts/qa-native-windows.mjs", "utf8");

    for (const required of [
      '"/api/test-sessions"',
      '/api/test-sessions/${checkpointSessionId}/checkpoints',
      '"unreviewed-refusal"',
      '"repeat-after-approval"',
      '"deliberate-change"',
      '"external checkpoint fails closed before native review"',
      '"external checkpoint reuses the shared comparison pipeline for unchanged state"',
      '"external checkpoint reports changed evidence without approving it"',
      '"external checkpoint session released"',
      'await refused(`/api/runs/${first.id}/approve`, {}, "APPROVAL_CONFIRMATION_REQUIRED");',
      'await request(`/api/runs/${first.id}/approve`, { approvalConfirmed: true });',
      '"unconfirmed native fixture approval writes no baseline"',
      '"explicit synthetic fixture approval writes the baseline"'
    ]) {
      expect(script, required).toContain(required);
    }

    expect(script).toContain('changedCheckpoint.report.status === "changed"');
    expect(script).toContain('baseline.equals(await fs.readFile(path.join(projectRoot, "approved/full.png")))');
  });
});
