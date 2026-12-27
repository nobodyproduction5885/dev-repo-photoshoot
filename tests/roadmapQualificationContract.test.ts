import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("repository-owned roadmap qualifier", () => {
  it("uses accepted Toolkit primitives and does not run a stale native fixture", async () => {
    const source = await fs.readFile("scripts/Test-RoadmapQualification.ps1", "utf8");
    for (const required of [
      "# NW-Revision: 1",
      "Assert-NwRepoState @Assertion",
      "Invoke-NwCli -FilePath $Command.Tool",
      "Test-NwScript -Path $File.FullName",
      "scripts\\build-native-fixture.mjs",
      "native QA fixture-only build",
      "scripts\\qa-roadmap-package.mjs",
      "scripts\\qa-roadmap-platform.mjs",
      "scripts\\qa-roadmap-native.mjs"
    ]) {
      expect(source).toContain(required);
    }
    expect(source).not.toContain("git reset");
    expect(source).not.toContain("git clean");
    expect(source).not.toContain("Remove-Item");
    expect(source).not.toContain("Invoke-NwStage");
    expect(source).not.toContain("-AllowCandidate");
  });
});
