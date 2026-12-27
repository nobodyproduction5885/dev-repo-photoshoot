import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("native input witness contract", () => {
  it("distinguishes owner activity from injected global input and target takeover", async () => {
    const [fixture, qa] = await Promise.all([
      fs.readFile("tests/native/fixture.cpp", "utf8"),
      fs.readFile("scripts/qa-native-windows.mjs", "utf8")
    ]);

    for (const required of [
      "WH_MOUSE_LL",
      "MSLLHOOKSTRUCT",
      "LLMHF_INJECTED",
      "LLMHF_LOWER_IL_INJECTED",
      "injectedMouseEvents",
      "lowerIntegrityInjectedMouseEvents",
      "targetForegroundSamples",
      "targetForegroundEvents"
    ]) {
      expect(fixture, required).toContain(required);
    }

    for (const required of [
      'witness.phase === "uia-invoke"',
      "witness.injectedMouseEvents === 0",
      "witness.lowerIntegrityInjectedMouseEvents === 0",
      "witness.injectedKeyboardEvents === 0",
      "witness.targetForegroundSamples === 0",
      "witness.targetForegroundEvents === 0",
      "keeps the reviewed target in the background",
      "native action phase emits no injected global mouse or keyboard input",
      "ambient injected input observed outside the action phase",
      '!helperSource.includes("SetCursorPos(")',
      '!helperSource.includes("SetPhysicalCursorPos(")',
      '!helperSource.includes("mouse_event(")',
      '!helperSource.includes("keybd_event(")'
    ]) {
      expect(qa, required).toContain(required);
    }

    expect(qa).not.toContain("witness.cursorMoves === 0");
    expect(qa).not.toContain("witness.keyboardEvents === 0");
    expect(qa).not.toContain("witness.cursorUnchanged &&");
    expect(qa).not.toContain("witness.foregroundUnchanged &&");
  });
});
