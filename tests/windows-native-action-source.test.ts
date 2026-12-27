import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("reviewed native Win32 button action source contract", () => {
  it("uses only the bounded direct-child WM_COMMAND/BN_CLICKED transport", async () => {
    const source = await fs.readFile("native/windows/main.cpp", "utf8");

    for (const required of [
      "GetParent(control) == hwnd",
      "BS_PUSHBUTTON",
      "BS_DEFPUSHBUTTON",
      "GetDlgCtrlID(control)",
      "controlId > 0 && controlId <= 0xffff",
      "MAKEWPARAM(static_cast<WORD>(controlId), BN_CLICKED)",
      "SendMessageTimeoutW(hwnd, WM_COMMAND",
      'text("win32-button-command")',
      'GetForegroundWindow() != hwnd'
    ]) {
      expect(source, required).toContain(required);
    }

    for (const forbidden of [
      "invoke->Invoke()",
      "BM_CLICK,",
      "SetForegroundWindow(",
      "SetActiveWindow(",
      "SetFocus(",
      "SendInput("
    ]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
  });
});
