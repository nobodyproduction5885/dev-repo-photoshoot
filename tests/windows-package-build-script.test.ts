import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Windows package candidate identity contract", () => {
  it("binds acceptance package artifacts to an exact clean source revision", async () => {
    const script = await fs.readFile("scripts/Build-Windows-Installer.ps1", "utf8");

    for (const required of [
      "[string]$ExpectedHead",
      "[switch]$RequireClean",
      "git.exe",
      "status --porcelain",
      "npm run package:win",
      "Source HEAD changed during packaging",
      "Repo-Photoshoot-Portable-$Version-x64.exe",
      "Repo-Photoshoot-Setup-$Version-x64.exe",
      "win-unpacked\\Repo Photoshoot.exe",
      "Get-FileHash",
      "SHA256",
      "repo-photoshoot.windows-package-candidate",
      "CANDIDATE-BUILD.json"
    ]) {
      expect(script, required).toContain(required);
    }

    expect(script).not.toContain("git reset");
    expect(script).not.toContain("git clean");
    expect(script).not.toContain("git checkout --");
  });
});
