import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("source native QA harness contract", () => {
  it("keeps the canonical native acceptance command fail-closed and self-identifying", async () => {
    const [script, packageText] = await Promise.all([
      fs.readFile("scripts/qa-native-source.mjs", "utf8"),
      fs.readFile("package.json", "utf8")
    ]);
    const packageJson = JSON.parse(packageText) as { scripts?: Record<string, string> };

    expect(packageJson.scripts?.["qa:native"]).toBe("node scripts/qa-native-source.mjs");

    for (const required of [
      'process.platform !== "win32" || process.arch !== "x64"',
      '"--expected-branch"',
      '"--expected-head"',
      '["status", "--porcelain"]',
      '["diff", "--check"]',
      '["scripts/build-native.mjs", "--fixture"]',
      'PHOTOSHOOT_HOME: home',
      'PHOTOSHOOT_NATIVE_HELPER: helper',
      '"PHOTOSHOOT_API_TOKEN"',
      'runNativeQa({ origin, output, helper })',
      'helperReceipt.bytes !== helperBytes.length',
      'String(helperReceipt.sha256).toLowerCase() !== helperSha256',
      'finalWorktreeClean',
      '"source-native-qa.json"'
    ]) {
      expect(script, required).toContain(required);
    }

    expect(script).not.toContain("SetForegroundWindow(");
    expect(script).not.toContain("SetActiveWindow(");
    expect(script).not.toContain("SendInput(");
  });
});
