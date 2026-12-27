import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

// Build-time only. The shipped helper uses /MT and Windows system libraries.
if (process.platform !== "win32") {
  console.log("Native WGC helper: Windows build only.");
  process.exit(0);
}
if (process.arch !== "x64") throw new Error("The native WGC helper currently supports x64 builds only.");
const root = fileURLToPath(new URL("../", import.meta.url));
const native = path.join(root, "native", "windows");
const output = path.join(native, "bin", "x64");
const object = path.join(native, "obj");
const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
const installation = spawnSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], {
  cwd: root, encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024
});
if (installation.status !== 0 || !installation.stdout.trim()) throw new Error("MSVC x64 and a Windows SDK with C++/WinRT are required to build the helper.");
const vcvars = path.join(installation.stdout.trim(), "VC", "Auxiliary", "Build", "vcvars64.bat");
const binary = path.join(output, "photoshoot-wgc.exe");
await fs.mkdir(output, { recursive: true });
await fs.mkdir(object, { recursive: true });
// cmd.exe is used only for the compiler's own environment setup. Inputs here
// are fixed build paths, never manifest commands or target-window data.
const quote = value => { if (/["%\r\n]/.test(value)) throw Error("Unsupported compiler path."); return `"${value}"`; };
const script = path.join(object, "build.cmd");
const dependencyFile = path.join(object, "dependencies.txt");
await fs.writeFile(script, `@echo off\r\ncall ${quote(vcvars)} >nul\r\nif errorlevel 1 exit /b %errorlevel%\r\ncl /nologo /std:c++20 /EHsc /O2 /MT /W4 /DUNICODE /D_UNICODE /permissive- /Brepro ${quote(path.join(native, "main.cpp"))} ${quote(path.join(native, "capture.cpp"))} /Fe:${quote(binary)} /link /Brepro user32.lib dwmapi.lib d3d11.lib dxgi.lib windowsapp.lib advapi32.lib ole32.lib uiautomationcore.lib\r\nif errorlevel 1 exit /b %errorlevel%\r\ndumpbin /nologo /dependents ${quote(binary)} > ${quote(dependencyFile)}\r\nexit /b %errorlevel%\r\n`);
const result = spawnSync(process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", ["/d", "/c", script], {
  cwd: object, encoding: "utf8", windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024
});
process.stdout.write(result.stdout || ""); process.stderr.write(result.stderr || "");
if (result.error || result.status !== 0) throw new Error(`Native helper build failed (${result.status}): ${result.error?.message || "see compiler diagnostics"}`);
const bytes = await fs.readFile(binary);
const pe = bytes.readUInt32LE(0x3c);
if (bytes.toString("ascii", 0, 2) !== "MZ" || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664) throw Error("Expected a Windows x64 PE executable.");
const dependencies = (await fs.readFile(dependencyFile, "utf8")).split(/\r?\n/).map(line => line.trim()).filter(line => /^[\w.-]+\.dll$/i.test(line)).sort();
const systemDll = /^(?:USER32|dwmapi|d3d11|KERNEL32|OLE32|OLEAUT32|UIAutomationCore|api-ms-win-(?:core|security)-[a-z0-9-]+)\.dll$/i;
if (!dependencies.length || dependencies.length > 64 || dependencies.some(name => !systemDll.test(name))) throw Error("Unexpected native execution dependency: " + dependencies.join(", "));
const receipt = { protocol: 1, architecture: "x64", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), dependencies };
await fs.writeFile(path.join(output, "build.json"), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt));

if (process.argv.includes("--fixture")) {
  const fixture = path.join(output, "photoshoot-native-fixture.exe");
  await fs.writeFile(script, `@echo off\r\ncall ${quote(vcvars)} >nul\r\nif errorlevel 1 exit /b %errorlevel%\r\ncl /nologo /std:c++20 /EHsc /O2 /MT /DUNICODE /D_UNICODE /Brepro ${quote(path.join(root, "tests", "native", "fixture.cpp"))} /Fe:${quote(fixture)} /link /Brepro user32.lib gdi32.lib advapi32.lib\r\nexit /b %errorlevel%\r\n`);
  const qa = spawnSync(process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", ["/d", "/c", script], {
    cwd: object, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024
  });
  process.stdout.write(qa.stdout || ""); process.stderr.write(qa.stderr || "");
  if (qa.error || qa.status !== 0) throw new Error("Native QA fixture build failed.");
}
