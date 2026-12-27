import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("complete Windows candidate acceptance contract", () => {
  it("keeps source, package, install, and cleanup gates bound to one exact revision", async () => {
    const script = await fs.readFile("scripts/Accept-Windows-Candidate.ps1", "utf8");

    for (const required of [
      "[string]$ExpectedHead",
      "[string]$ExpectedBranch = 'main'",
      "fetch', '--prune', 'origin'",
      "origin/$ExpectedBranch",
      "scripts\\Verify-Windows.ps1",
      "scripts\\qa-native-source.mjs",
      "--expected-head",
      "scripts\\Build-Windows-Installer.ps1",
      "-RequireClean",
      "release\\CANDIDATE-BUILD.json",
      "Test-CandidateArtifact",
      "qa-package-recorder.mjs",
      "Unpacked native package acceptance",
      "Portable native package acceptance",
      "Installed native package acceptance",
      "Get-OptionalPropertyValue",
      '$InputObject.PSObject.Properties[$Name]',
      "Get-RepoPhotoshootInstallEntries",
      "An existing registered Repo Photoshoot installation is present",
      '"/D=$InstallRoot"',
      "Uninstall*.exe",
      "Assert-NoNewShortcuts",
      "Assert-RepoIdentity -Stage 'Final'",
      "windows-candidate-acceptance.json"
    ]) {
      expect(script, required).toContain(required);
    }

    expect(script).not.toContain("git reset");
    expect(script).not.toContain("git clean");
    expect(script).not.toContain("git checkout --");
    expect(script).not.toContain("$Properties.DisplayName");
    expect(script).not.toContain("$Properties.InstallLocation");
    expect(script).not.toContain("$Properties.UninstallString");
    expect(script).not.toContain("SetForegroundWindow(");
    expect(script).not.toContain("SendInput(");
  });
});
