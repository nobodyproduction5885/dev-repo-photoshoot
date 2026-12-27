export const RUN_ARTIFACT_KINDS = ["raw", "framed", "final", "diff", "report"] as const;
export type RunArtifactKind = typeof RUN_ARTIFACT_KINDS[number];

export function runArtifactUrl(runId: string, kind: RunArtifactKind): string {
  return `/api/artifacts/runs/${encodeURIComponent(runId)}/${kind}`;
}

export function baselineArtifactUrl(projectId: string, shotId: string): string {
  return `/api/artifacts/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/baseline`;
}
