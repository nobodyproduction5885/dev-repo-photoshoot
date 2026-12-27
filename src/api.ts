import type { RecordingPlan, RecordingSnapshot, RecordingStart, InteractionRequest, SequenceEdit, PackOptions, RecordingSavePreview } from "./shared/recording";
import type {
  ApplyOnboardingRequest,
  ApplyOnboardingResult,
  LaunchTestResult,
  OnboardingProjectDraft,
  ProjectConfigurationPreview,
  RepositoryInspection,
  TestLaunchRequest
} from "./shared/onboarding";
import type {
  LoadedProject,
  RunReport,
  SceneManifest,
  ShotManifest,
  StudioSnapshot
} from "./shared/types";

export interface ArtifactUrls {
  raw?: string;
  framed?: string;
  final?: string;
  diff?: string;
  report?: string;
}

export interface SerializedRunReport extends RunReport {
  artifactUrls: ArtifactUrls;
}

export interface NativeWindowCandidate {
  hwnd: string;
  pid: number;
  threadId: number;
  created: string;
  executablePath: string;
  executable: string;
  executableFileId: string;
  windowClass: string;
  title: string;
  integrity: number;
  bounds: [number, number, number, number];
  visible: boolean;
  minimized: boolean;
  cloaked: boolean;
  protectionKnown: boolean;
  displayAffinity: number;
  refusal: string;
  candidate: number;
}

export interface NativeDiscovery {
  discoveryId: string;
  expiresAt: number;
  resolution: "unique" | "ambiguous" | "missing";
  windows: NativeWindowCandidate[];
}

export interface NativeUiaNode {
  id: string;
  parentId: string | null;
  depth: number;
  automationId: string;
  controlType: number;
  controlTypeName: string;
  name: string;
  className: string;
  frameworkId: string;
  enabled: boolean;
  offscreen: boolean;
  keyboardFocusable: boolean;
  password: boolean;
  bounds: [number, number, number, number];
  patterns: {
    invoke: boolean;
    value: boolean;
    selectionItem: boolean;
    toggle: boolean;
    expandCollapse: boolean;
  };
}

export interface NativeUiaInspection {
  protocol: 1;
  ok: true;
  inspectionId: string;
  truncated: boolean;
  nodes: NativeUiaNode[];
}

export interface NativeActionTarget {
  automationId: string;
  controlType: number;
  controlTypeName: string;
  name: string;
  className: string;
  frameworkId: string;
  bounds: [number, number, number, number];
}

export interface NativeActionPreview {
  actionReviewId: string;
  expiresAt: number;
  action: "invoke";
  transport: "win32-button-command";
  target: NativeActionTarget;
}

export interface NativeActionExecution {
  executed: true;
  action: "invoke";
  transport: "win32-button-command";
}

export interface DoctorReport {
  node: string;
  platform: string;
  architecture: string;
  chromiumExecutable: string;
  chromiumInstalled: boolean;
  workspaceFile: string;
  runsDirectory: string;
  projectCount: number;
}

function token(): string | undefined {
  const value = localStorage.getItem("photoshoot.apiToken")?.trim();
  return value || undefined;
}

async function authenticatedResponse(url: string, init?: RequestInit): Promise<Response> {
  // Never forward a local credential to a supplied foreign URL or a redirect.
  if (!url.startsWith("/api/") || url.includes("\\")) throw new Error("Expected a local API route.");
  const apiToken = token();
  return fetch(url, {
    ...init,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      ...(apiToken ? { "x-photoshoot-token": apiToken } : {}),
      ...(init?.headers ?? {})
    }
  });
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authenticatedResponse(url, init);
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = typeof body === "object" && body && "error" in body
      ? String((body as { error: unknown }).error)
      : String(body || `Request failed: ${response.status}`);
    throw new Error(message);
  }
  return body as T;
}

export const api = {
  recordingPlan(projectId: string, sceneId: string) {
    return request<RecordingPlan>("/api/projects/" + encodeURIComponent(projectId) + "/recording-plan", { method: "POST", body: JSON.stringify({ sceneId }) });
  },
  startRecording(input: RecordingStart) {
    return request<RecordingSnapshot>("/api/recordings", { method: "POST", body: JSON.stringify(input) });
  },
  stopRecording(id: string) {
    return request("/api/recordings/" + encodeURIComponent(id), { method: "DELETE" });
  },
  recording(id: string) { return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id)); },
  recordingPreview(id: string) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/preview", { method: "POST", body: "{}" });
  },
  inspectRecording(id: string, input: { frameRevision: number; x?: number; y?: number; selector?: string }) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/inspect", { method: "POST", body: JSON.stringify(input) });
  },
  interactRecording(id: string, input: InteractionRequest) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/interact", { method: "POST", body: JSON.stringify(input) });
  },
  editRecording(id: string, sequenceRevision: number, edit: SequenceEdit) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/edit", { method: "POST", body: JSON.stringify({ sequenceRevision, edit }) });
  },
  replayRecording(id: string, sequenceRevision: number, through: number) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/replay", { method: "POST", body: JSON.stringify({ sequenceRevision, through }) });
  },
  checkpointRecording(id: string, sequenceRevision: number, checkpoint: { id: string; name: string }) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/checkpoint", { method: "POST", body: JSON.stringify({ sequenceRevision, checkpoint }) });
  },
  previewRecordingSave(id: string, sequenceRevision: number, pack?: PackOptions) {
    return request<RecordingSavePreview>("/api/recordings/" + encodeURIComponent(id) + "/save-preview", { method: "POST", body: JSON.stringify({ sequenceRevision, pack }) });
  },
  saveRecording(id: string, preview: RecordingSavePreview, allowOverwrite: boolean) {
    return request<RecordingSnapshot>("/api/recordings/" + encodeURIComponent(id) + "/save", { method: "POST", body: JSON.stringify({ fingerprint: preview.fingerprint, sequenceRevision: preview.sequenceRevision, fileRevision: preview.fileRevision, confirmed: true, allowOverwrite }) });
  },

  async artifactBlob(url: string, signal: AbortSignal) {
    const response = await authenticatedResponse(url, { signal });
    if (!response.ok) throw new Error(`Artifact request failed: ${response.status}`);
    return response.blob();
  },
  snapshot(projectId?: string) {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return request<StudioSnapshot>(`/api/snapshot${query}`);
  },
  project(projectId: string) {
    return request<LoadedProject>(`/api/projects/${encodeURIComponent(projectId)}`);
  },
  runs(limit = 100) {
    return request<SerializedRunReport[]>(`/api/runs?limit=${limit}`);
  },
  inspectRepository(root: string) {
    return request<RepositoryInspection>("/api/onboarding/inspect", {
      method: "POST",
      body: JSON.stringify({ root })
    });
  },
  previewOnboarding(draft: OnboardingProjectDraft) {
    return request<ProjectConfigurationPreview>("/api/onboarding/preview", {
      method: "POST",
      body: JSON.stringify({ draft })
    });
  },
  testOnboardingLaunch(input: TestLaunchRequest) {
    return request<LaunchTestResult>("/api/onboarding/test", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },
  applyOnboarding(input: ApplyOnboardingRequest) {
    return request<ApplyOnboardingResult>("/api/onboarding/apply", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },
  nativeSupport() {
    return request<{ supported: boolean; architecture: "x64"; maxDimension: number; maxBytes: number; frameDeadlineMs: number; reviewLifetimeMs: number }>("/api/native/support");
  },
  nativeDiscover(projectId: string) {
    return request<NativeDiscovery>(`/api/native/${encodeURIComponent(projectId)}/discover`, {
      method: "POST",
      body: "{}"
    });
  },
  nativeReview(projectId: string, discoveryId: string, hwnd: string) {
    return request<{ reviewed: true; expiresAt: number }>(`/api/native/${encodeURIComponent(projectId)}/review`, {
      method: "POST",
      body: JSON.stringify({ discoveryId, hwnd, reviewConfirmed: true })
    });
  },
  nativeInspect(projectId: string) {
    return request<NativeUiaInspection>(`/api/native/${encodeURIComponent(projectId)}/inspect`, {
      method: "POST",
      body: "{}"
    });
  },
  nativePreviewAction(projectId: string, inspectionId: string, nodeId: string) {
    return request<NativeActionPreview>(`/api/native/${encodeURIComponent(projectId)}/action-preview`, {
      method: "POST",
      body: JSON.stringify({ inspectionId, nodeId, action: "invoke" })
    });
  },
  nativeExecuteAction(projectId: string, actionReviewId: string) {
    return request<NativeActionExecution>(`/api/native/${encodeURIComponent(projectId)}/action-execute`, {
      method: "POST",
      body: JSON.stringify({ actionReviewId, reviewConfirmed: true })
    });
  },
  nativeRelease(projectId: string) {
    return request<{ released: true }>(`/api/native/${encodeURIComponent(projectId)}/review`, {
      method: "DELETE"
    });
  },
  runShot(projectId: string, shotId: string) {
    return request<SerializedRunReport>(
      `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/run`,
      { method: "POST", body: "{}" }
    );
  },
  runPack(projectId: string, packId: string) {
    return request<SerializedRunReport[]>(
      `/api/projects/${encodeURIComponent(projectId)}/packs/${encodeURIComponent(packId)}/run`,
      { method: "POST", body: "{}" }
    );
  },
  saveShot(projectId: string, shot: ShotManifest, create = false) {
    const url = create
      ? `/api/projects/${encodeURIComponent(projectId)}/shots`
      : `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shot.id)}`;
    return request<ShotManifest>(url, {
      method: create ? "POST" : "PUT",
      body: JSON.stringify(shot)
    });
  },
  saveScene(projectId: string, scene: SceneManifest) {
    return request<SceneManifest>(
      `/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(scene.id)}`,
      { method: "PUT", body: JSON.stringify(scene) }
    );
  },
  approve(runId: string) {
    return request<{ approved: boolean; destination: string; baselineUrl?: string }>(
      `/api/runs/${encodeURIComponent(runId)}/approve`,
      { method: "POST", body: JSON.stringify({ approvalConfirmed: true }) }
    );
  },
  baseline(projectId: string, shotId: string) {
    return request<{ exists: boolean; path: string; url?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/baseline`
    );
  },
  register(root: string) {
    return request<LoadedProject>("/api/projects/register", {
      method: "POST",
      body: JSON.stringify({ root })
    });
  },
  createProject(input: {
    root: string;
    name: string;
    id?: string;
    description?: string;
    url: string;
    startCommand?: string;
    workingDirectory?: string;
    readyPath?: string;
    initialPath?: string;
    environment?: Record<string, string>;
  }) {
    return request("/api/projects/init", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },
  unregister(projectId: string) {
    return request<void>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: "DELETE"
    });
  },
  doctor() {
    return request<DoctorReport>("/api/doctor");
  }
};
