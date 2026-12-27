import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("installed Windows candidate resume contract", () => {
  it("reuses a proven package only when post-candidate changes are non-shipping acceptance files", async () => {
    const script = await fs.readFile("scripts/Accept-Windows-Installed-Candidate.ps1", "utf8");

    for (const required of [
      "[string]$ExpectedHead",
      "[string]$CandidateHead",
      '"$CandidateHead..$ExpectedHead"',
      "^AGENTS\\.md$",
      "^docs/",
      "^tests/",
      "^scripts/qa-native-windows\\.mjs$",
      "^scripts/qa-package-recorder\\.mjs$",
      "^scripts/qa-owned-shutdown\\.mjs$",
      "^scripts/qa-owned-shutdown\\.d\\.mts$",
      "^scripts/build-native-fixture\\.mjs$",
      "^scripts/Accept-Windows-Candidate\\.ps1$",
      "^scripts/Accept-Windows-Installed-Candidate\\.ps1$",
      "^scripts/Verify-Windows\\.ps1$",
      "^native/windows/README\\.md$",
      "Shipping/build inputs changed after the package candidate",
      "release\\CANDIDATE-BUILD.json",
      "Candidate receipt source HEAD",
      "Assert-Artifact",
      "scripts\\build-native-fixture.mjs",
      "Current QA JavaScript syntax",
      "Current QA TypeScript",
      "Current QA shutdown/resume unit tests",
      "Installed native package acceptance",
      "Uninstall*.exe",
      "Assert-NoNewShortcuts",
      "installed-candidate-acceptance.json"
    ]) {
      expect(script, required).toContain(required);
    }

    expect(script.trimEnd()).toMatch(/Write-Host 'PASS — installed candidate acceptance and cleanup' -ForegroundColor Green$/);
    expect(script.match(/PASS — installed candidate acceptance and cleanup/g) ?? []).toHaveLength(1);
    expect(script.match(/\$Allowed = @\(/g) ?? []).toHaveLength(1);
    expect(script.match(/build-native-fixture\.mjs/g) ?? []).toHaveLength(2);
    expect(script).not.toContain("scripts\\build-native.mjs");
    expect(script).toContain("^scripts/build-native-fixture\\.mjs$");

    for (const forbidden of [
      "git reset",
      "git clean",
      "git checkout --",
      "$Properties.DisplayName",
      "$Properties.InstallLocation",
      "$Properties.UninstallString"
    ]) {
      expect(script, forbidden).not.toContain(forbidden);
    }
  });
});
