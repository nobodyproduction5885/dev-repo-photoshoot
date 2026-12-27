import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

if (process.platform !== "win32") {
  throw new Error("Native QA fixture build requires Windows.");
}
if (process.arch !== "x64") {
  throw new Error("Native QA fixture build currently supports x64 only.");
}

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "tests", "native", "fixture.cpp");
const native = path.join(root, "native", "windows");
const output = path.join(native, "bin", "x64");
const object = path.join(native, "obj");
const fixture = path.join(output, "photoshoot-native-fixture.exe");
const receiptPath = path.join(output, "fixture-build.json");
const vswhere = path.join(
  process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
  "Microsoft Visual Studio",
  "Installer",
  "vswhere.exe"
);

const installation = spawnSync(vswhere, [
  "-latest",
  "-products", "*",
  "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
  "-property", "installationPath"
], {
  cwd: root,
  encoding: "utf8",
  windowsHide: true,
  timeout: 30000,
  maxBuffer: 1024 * 1024
});
if (installation.error || installation.status !== 0 || !installation.stdout.trim()) {
  throw new Error(
    "MSVC x64 and a Windows SDK are required for the native QA fixture: " +
    (installation.error?.message || "vswhere did not resolve a toolchain")
  );
}

const vcvars = path.join(
  installation.stdout.trim(),
  "VC", "Auxiliary", "Build", "vcvars64.bat"
);
const quote = value => {
  if (/["%\r\n]/.test(value)) throw new Error("Unsupported compiler path.");
  return '"' + value + '"';
};

await fs.mkdir(output, { recursive: true });
await fs.mkdir(object, { recursive: true });

const script = path.join(object, "build-fixture-only.cmd");
await fs.writeFile(
  script,
  "@echo off\r\n" +
  "call " + quote(vcvars) + " >nul\r\n" +
  "if errorlevel 1 exit /b %errorlevel%\r\n" +
  "cl /nologo /std:c++20 /EHsc /O2 /MT /DUNICODE /D_UNICODE /Brepro " +
  quote(source) + " /Fe:" + quote(fixture) +
  " /link /Brepro user32.lib gdi32.lib advapi32.lib\r\n" +
  "exit /b %errorlevel%\r\n"
);

const started = Date.now();
const result = spawnSync(
  process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
  ["/d", "/c", script],
  {
    cwd: object,
    encoding: "utf8",
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 4 * 1024 * 1024
  }
);
process.stdout.write(result.stdout || "");
process.stderr.write(result.stderr || "");

if (result.error || result.status !== 0) {
  throw new Error(
    "Native QA fixture build failed: status=" + String(result.status) +
    ", signal=" + String(result.signal) +
    ", error=" + (result.error?.message || "compiler failure; see diagnostics")
  );
}

const bytes = await fs.readFile(fixture);
const pe = bytes.readUInt32LE(0x3c);
if (
  bytes.toString("ascii", 0, 2) !== "MZ" ||
  bytes.readUInt32LE(pe) !== 0x4550 ||
  bytes.readUInt16LE(pe + 4) !== 0x8664
) {
  throw new Error("Expected an x64 Windows PE QA fixture.");
}

const receipt = {
  schemaVersion: 1,
  kind: "repo-photoshoot.native-fixture-build",
  architecture: "x64",
  source: "tests/native/fixture.cpp",
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  durationMs: Date.now() - started
};
await fs.writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
console.log(JSON.stringify(receipt));
