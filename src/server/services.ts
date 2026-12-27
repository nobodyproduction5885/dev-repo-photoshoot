import { WorkspaceRegistry } from "./workspace.js";
import { ProjectStore } from "./project-store.js";
import { RunStore } from "./run-store.js";
import { CaptureEngine } from "./capture-engine.js";
import { OnboardingService } from "./onboarding-service.js";
import { RecordingService } from "./recording-service.js";
import { CheckpointService } from "./checkpoint-service.js";
import { WebCheckpointService } from "./web-checkpoint-service.js";
import { AssetService } from "./asset-service.js";
import { getAppPaths } from "./paths.js";

export interface Services {
  workspace: WorkspaceRegistry; projects: ProjectStore; runs: RunStore;
  capture: CaptureEngine; onboarding: OnboardingService; recording: RecordingService;
  checkpoints: CheckpointService; webCheckpoints: WebCheckpointService; assets: AssetService;
}
export async function createServices(): Promise<Services> {
  const paths = getAppPaths(), workspace = new WorkspaceRegistry(paths), runs = new RunStore(paths);
  await workspace.initialize(); await runs.initialize();
  const projects = new ProjectStore(workspace, runs), capture = new CaptureEngine(projects, runs);
  const onboarding = new OnboardingService(workspace, projects), recording = new RecordingService(projects);
  const checkpoints = new CheckpointService(projects, capture), webCheckpoints = new WebCheckpointService(projects, capture), assets = new AssetService(projects, runs, capture);
  return { workspace, projects, runs, capture, onboarding, recording, checkpoints, webCheckpoints, assets };
}
