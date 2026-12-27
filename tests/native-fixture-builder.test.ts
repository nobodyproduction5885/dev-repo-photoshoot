import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("native fixture-only builder contract", () => {
  it("builds only the QA fixture with bounded diagnostics and no shipping helper output", async () => {
    const script = await fs.readFile("scripts/build-native-fixture.mjs", "utf8");
    for (const required of [
      'tests", "native", "fixture.cpp"', '"photoshoot-native-fixture.exe"', '"build-fixture-only.cmd"',
      "timeout: 180000", "user32.lib gdi32.lib advapi32.lib", "status=", "signal=",
      '"repo-photoshoot.native-fixture-build"', '"fixture-build.json"'
    ]) expect(script, required).toContain(required);
    expect(script).not.toContain("native/windows/main.cpp");
    expect(script).not.toContain("photoshoot-wgc.exe");
    // Match the shipping receipt filename, not its substring inside fixture-build.json.
    expect(script).not.toContain('"build.json"');
  });
});
