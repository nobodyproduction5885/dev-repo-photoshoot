import type { PixelRect } from "../shared/frame.js";
import type {
  LoadedProject,
  SceneManifest,
  ShotManifest,
  ValidationResult
} from "../shared/types.js";

/**
 * Target-specific work stops at a deterministic raw capture plus the framing
 * and validation facts needed by the shared capture pipeline.
 *
 * Composition, comparison, run persistence, pack iteration, and approval stay
 * outside runners so web and native targets cannot drift into separate
 * products.
 */
export interface RunnerCaptureContext {
  project: LoadedProject;
  scene: SceneManifest;
  shot: ShotManifest;
  rawPath: string;
}

export interface RunnerCaptureResult {
  source: string;
  framePixels: PixelRect;
  validation: ValidationResult;
}

export interface CaptureRunner {
  readonly kind: LoadedProject["manifest"]["target"]["kind"];

  /**
   * Best currently-known capture facts for diagnostics and failed reports.
   *
   * Runners update this state as staging progresses so a late failure (for
   * example, raw screenshot I/O) does not discard validation or frame facts
   * that were already computed. This must never expose credentials or
   * unrelated desktop state.
   */
  currentCapture(): Partial<RunnerCaptureResult>;

  capture(context: RunnerCaptureContext): Promise<RunnerCaptureResult>;

  /**
   * Release every resource acquired by the runner.
   *
   * Implementations must attempt all owned cleanup and surface cleanup
   * failures. CaptureEngine treats runner cleanup failure as run failure.
   */
  stop(): Promise<void>;
}

export type CaptureRunnerFactory = (project: LoadedProject) => CaptureRunner;
