import fs from "node:fs/promises";
import type { CaptureRunner, RunnerCaptureContext, RunnerCaptureResult } from "./capture-runner.js";
import { fallbackFrame } from "../shared/frame.js";
import { nativeError, nativePng } from "./windows-helper.js";
import { portableNativeSource, type WindowsTargets } from "./windows-targets.js";

export class WindowsCaptureRunner implements CaptureRunner {
  readonly kind = "windows" as const;
  private current: Partial<RunnerCaptureResult> = {};
  constructor(private readonly targets: WindowsTargets) {}
  currentCapture() { return this.current; }

  async capture({ project, scene, shot, rawPath }: RunnerCaptureContext): Promise<RunnerCaptureResult> {
    this.current = {};
    if (project.manifest.target.kind !== "windows") throw nativeError("WINDOWS_TARGET_REQUIRED");
    if (scene.path !== "" || scene.steps.length || Object.keys(scene).some(key =>
      !["version", "id", "name", "description", "path", "steps"].includes(key)) ||
      Object.keys(shot.validation).length || Object.keys(project.manifest.defaults ?? {}).length ||
      shot.frame.kind === "anchor" || (shot.viewport.deviceScaleFactor !== undefined && shot.viewport.deviceScaleFactor !== 1)) {
      throw nativeError("UNSUPPORTED_NATIVE_SEMANTICS");
    }
    const frame = await this.targets.capture(project);
    if (frame.width !== shot.viewport.width || frame.height !== shot.viewport.height) throw nativeError("WINDOW_SIZE_MISMATCH");
    const result: RunnerCaptureResult = {
      source: portableNativeSource(project.manifest.target),
      framePixels: fallbackFrame(shot.frame, { width: frame.width, height: frame.height }),
      validation: { passed: true, checks: [
        { kind: "nativeIdentity", label: "Reviewed window identity revalidated before and after capture", passed: true },
        { kind: "nativeSurface", label: "Expected window dimensions; BGRA8 surface with cursor excluded", passed: true }
      ] }
    };
    // Preserve already-reviewed capture facts before image encoding/file I/O so
    // a late local write failure does not erase useful failure diagnostics.
    this.current = result;
    const png = nativePng(frame);
    await fs.writeFile(rawPath, png, { flag: "wx" });
    return result;
  }

  // The short-lived review session belongs to WindowsTargets, not a shot.
  async stop(): Promise<void> {}
}
