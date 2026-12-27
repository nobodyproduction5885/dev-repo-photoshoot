import { PointCanvas } from "./PointCanvas";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Aperture,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  GripVertical,
  MousePointerClick,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X
} from "lucide-react";
import { api, type SerializedRunReport } from "../api";
import type { LoadedProject, ShotStep, StudioSnapshot } from "../shared/types";
import {
  addClickPoint,
  clickPointEntries,
  moveClickPoint,
  removeClickPoint,
  updateClickPoint
} from "../shared/point-actions";

type Notice = { kind: "success" | "error" | "info"; text: string };
type PointPosition = { x: number; y: number };

function equalSteps(left: ShotStep[], right: ShotStep[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function summarize(step: ShotStep): string {
  switch (step.action) {
    case "goto": return `Go to ${step.path || "/"}`;
    case "click": return `Click ${step.selector}`;
    case "clickPoint": return step.label || `Point ${step.x.toFixed(3)}, ${step.y.toFixed(3)}`;
    case "fill": return `Fill ${step.selector}`;
    case "press": return `Press ${step.key}${step.selector ? ` on ${step.selector}` : ""}`;
    case "select": return `Select ${step.value} in ${step.selector}`;
    case "hover": return `Hover ${step.selector}`;
    case "scroll": return `Scroll ${step.y}px${step.selector ? ` in ${step.selector}` : ""}`;
    case "waitFor": return `Wait for ${step.selector}`;
    case "wait": return `Wait ${step.milliseconds}ms`;
  }
}

function runNotice(report: SerializedRunReport): Notice {
  if (report.status === "failed") return { kind: "error", text: report.error || "The capture failed." };
  if (!report.comparison.baselineExists) {
    return { kind: "success", text: "Capture completed. No approved baseline exists yet." };
  }
  if (report.status === "changed") {
    return {
      kind: "info",
      text: `Capture completed with ${(report.comparison.changedRatio * 100).toFixed(3)}% visual change.`
    };
  }
  return { kind: "success", text: "Capture completed and matches the approved take." };
}

export function PointStudio() {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<StudioSnapshot>();
  const [project, setProject] = useState<LoadedProject>();
  const [shotId, setShotId] = useState<string>();
  const [runs, setRuns] = useState<SerializedRunReport[]>([]);
  const [steps, setSteps] = useState<ShotStep[]>([]);
  const [savedSteps, setSavedSteps] = useState<ShotStep[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const [addMode, setAddMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  const shot = project?.shots.find((candidate) => candidate.id === shotId) ?? project?.shots[0];
  const scene = shot ? project?.scenes.find((candidate) => candidate.id === shot.sceneId) : undefined;
  const points = useMemo(() => clickPointEntries(steps), [steps]);
  const dirty = useMemo(() => !equalSteps(steps, savedSteps), [savedSteps, steps]);
  const selectedStep = selectedIndex === undefined ? undefined : steps[selectedIndex];
  const selectedPoint = selectedStep?.action === "clickPoint" ? selectedStep : undefined;
  const sharedShotCount = scene
    ? project?.shots.filter((candidate) => candidate.sceneId === scene.id).length ?? 0
    : 0;
  const latestRun = useMemo(() => runs
    .filter((candidate) => candidate.projectId === project?.manifest.id && candidate.shotId === shot?.id)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0],
  [project?.manifest.id, runs, shot?.id]);

  const applyProject = (nextProject: LoadedProject, preferredShotId?: string): void => {
    const nextShot = nextProject.shots.find((candidate) => candidate.id === preferredShotId)
      ?? nextProject.shots[0];
    const nextScene = nextShot
      ? nextProject.scenes.find((candidate) => candidate.id === nextShot.sceneId)
      : undefined;
    setProject(nextProject);
    setShotId(nextShot?.id);
    setSteps(nextScene?.steps ?? []);
    setSavedSteps(nextScene?.steps ?? []);
    setSelectedIndex(undefined);
    setAddMode(false);
    setNotice(undefined);
  };

  const load = async (preferredProjectId?: string, preferredShotId?: string): Promise<void> => {
    setLoading(true);
    try {
      const [nextSnapshot, nextRuns] = await Promise.all([
        api.snapshot(preferredProjectId),
        api.runs(500)
      ]);
      setSnapshot(nextSnapshot);
      setRuns(nextRuns);
      const projectId = preferredProjectId
        ?? nextSnapshot.selected?.manifest.id
        ?? nextSnapshot.projects[0]?.id;
      if (!projectId) {
        setProject(undefined);
        setShotId(undefined);
        setSteps([]);
        setSavedSteps([]);
        return;
      }
      const nextProject = nextSnapshot.selected?.manifest.id === projectId
        ? nextSnapshot.selected
        : await api.project(projectId);
      if (nextProject) applyProject(nextProject, preferredShotId);
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && !snapshot) void load();
  }, [open, snapshot]);

  const discard = (): void => {
    setSteps(savedSteps);
    setSelectedIndex(undefined);
    setAddMode(false);
    setNotice(undefined);
  };

  const confirmDiscard = (): boolean => !dirty || window.confirm("Discard unsaved interaction-point changes?");

  const close = (): void => {
    if (!confirmDiscard()) return;
    if (dirty) discard();
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLElement>("[data-point-studio-close]")?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      launcher.current?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const chooseProject = async (projectId: string): Promise<void> => {
    if (!confirmDiscard()) return;
    setLoading(true);
    try {
      applyProject(await api.project(projectId));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  const chooseShot = (nextShotId: string): void => {
    if (!project || !confirmDiscard()) return;
    const nextShot = project.shots.find((candidate) => candidate.id === nextShotId);
    const nextScene = nextShot
      ? project.scenes.find((candidate) => candidate.id === nextShot.sceneId)
      : undefined;
    setShotId(nextShot?.id);
    setSteps(nextScene?.steps ?? []);
    setSavedSteps(nextScene?.steps ?? []);
    setSelectedIndex(undefined);
    setAddMode(false);
    setNotice(undefined);
  };

  const addPoint = (point: PointPosition): void => {
    const after = selectedIndex;
    const nextIndex = after === undefined ? steps.length : Math.min(steps.length, after + 1);
    setSteps(addClickPoint(steps, { ...point, label: "Point " + (points.length + 1) }, after));
    setSelectedIndex(nextIndex);
    setAddMode(false);
  };

  const persist = async (showSuccess = true): Promise<boolean> => {
    if (!project || !scene) return false;
    setSaving(true);
    try {
      const saved = await api.saveScene(project.manifest.id, { ...scene, steps });
      setProject((current) => current
        ? { ...current, scenes: current.scenes.map((candidate) => candidate.id === saved.id ? saved : candidate) }
        : current);
      setSteps(saved.steps);
      setSavedSteps(saved.steps);
      if (showSuccess) {
        setNotice({ kind: "success", text: `Saved ${saved.name} to .photoshoot/scenes/${saved.id}.json.` });
      }
      return true;
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveAndRun = async (): Promise<void> => {
    if (!project || !shot) return;
    if (dirty && !(await persist(false))) return;
    setRunning(true);
    setNotice({ kind: "info", text: "Starting target, replaying the scene, and capturing a new take…" });
    try {
      const report = await api.runShot(project.manifest.id, shot.id);
      setRuns((current) => [report, ...current.filter((candidate) => candidate.id !== report.id)]);
      setNotice(runNotice(report));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRunning(false);
    }
  };

  const moveSelected = (direction: -1 | 1): void => {
    if (selectedIndex === undefined) return;
    const result = moveClickPoint(steps, selectedIndex, direction);
    setSteps(result.steps);
    setSelectedIndex(result.stepIndex);
  };

  const deleteSelected = (): void => {
    if (selectedIndex === undefined) return;
    const next = removeClickPoint(steps, selectedIndex);
    if (next === steps) return;
    setSteps(next);
    setSelectedIndex(next.length ? Math.min(selectedIndex, next.length - 1) : undefined);
  };

  return (
    <>
      <button
        ref={launcher}
        type="button"
        className={`point-studio-launcher${open ? " is-open" : ""}`}
        aria-expanded={open}
        aria-controls="point-studio-panel"
        onClick={() => open ? close() : setOpen(true)}
      >
        <MousePointerClick size={18} />
        <span>Point Studio</span>
        {dirty ? <i aria-label="Unsaved changes" /> : null}
      </button>

      {open ? (
        <div className="point-studio-scrim" role="presentation" onPointerDown={(event) => {
          if (event.target === event.currentTarget) close();
        }}>
          <aside
            ref={panel}
            id="point-studio-panel"
            className="point-studio"
            role="dialog"
            aria-modal="true"
            aria-labelledby="point-studio-title"
            aria-describedby="point-studio-description"
          >
            <header className="point-studio__header">
              <div>
                <span className="point-studio__eyebrow"><Crosshair size={13} /> Deterministic interaction</span>
                <h2 id="point-studio-title">Point Studio</h2>
                <p id="point-studio-description">Place normalized fallback clicks on the latest raw capture.</p>
              </div>
              <button
                type="button"
                className="point-studio__icon-button"
                onClick={close}
                aria-label="Close Point Studio"
                data-point-studio-close
              >
                <X size={18} />
              </button>
            </header>

            <div className="point-studio__selectors">
              <label>
                Project
                <span>
                  <select
                    value={project?.manifest.id ?? ""}
                    disabled={loading}
                    onChange={(event) => void chooseProject(event.target.value)}
                  >
                    {(snapshot?.projects ?? []).map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={13} />
                </span>
              </label>
              <label>
                Shot
                <span>
                  <select
                    value={shot?.id ?? ""}
                    disabled={loading || !project?.shots.length}
                    onChange={(event) => chooseShot(event.target.value)}
                  >
                    {(project?.shots ?? []).map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={13} />
                </span>
              </label>
              <button
                type="button"
                className="point-studio__icon-button point-studio__refresh"
                onClick={() => {
                  if (confirmDiscard()) void load(project?.manifest.id, shot?.id);
                }}
                disabled={loading}
                aria-label="Refresh projects and takes"
              >
                <RefreshCw size={15} className={loading ? "is-spinning" : ""} />
              </button>
            </div>

            {!project || !shot || !scene ? (
              <div className="point-studio__empty">
                <Aperture size={26} />
                <strong>No editable shot</strong>
                <p>Create or register a project with at least one scene and shot.</p>
              </div>
            ) : (
              <>
                <section className="point-studio__canvas-section">
                  <div className="point-studio__canvas-toolbar">
                    <div>
                      <strong>{scene.name}</strong>
                      <span>{points.length} point{points.length === 1 ? "" : "s"} · {steps.length} total steps</span>
                    </div>
                    <button
                      type="button"
                      className={addMode ? "is-active" : ""}
                      onClick={() => setAddMode((current) => !current)}
                      disabled={!latestRun?.artifactUrls.raw}
                    >
                      <Plus size={14} /> {addMode ? "Click image" : "Add point"}
                    </button>
                  </div>

                  <PointCanvas image={latestRun?.artifactUrls.raw} alt={shot.name + " raw capture"} viewport={shot.viewport}
                    points={points.map(({ stepIndex, step }) => ({ ...step, index: stepIndex }))} selected={selectedIndex} placing={addMode}
                    onPlace={addPoint} onMove={(index, point) => setSteps(current => updateClickPoint(current, index, point))}
                    onSelect={index => { setSelectedIndex(index); setAddMode(false); }} />

                  <div className="point-studio__canvas-meta">
                    <span>Viewport {shot.viewport.width} × {shot.viewport.height}</span>
                    <span>{latestRun ? `Take ${new Date(latestRun.startedAt).toLocaleString()}` : "No take"}</span>
                  </div>
                </section>

                {sharedShotCount > 1 ? (
                  <p className="point-studio__shared-note">
                    This scene is shared by {sharedShotCount} shots. Saved actions will stage all of them.
                  </p>
                ) : null}

                <section className="point-studio__sequence">
                  <header>
                    <div><GripVertical size={14} /><strong>Scene sequence</strong></div>
                    <span>Select any row to insert a new point after it.</span>
                  </header>
                  <div className="point-studio__steps">
                    {steps.length ? steps.map((step, index) => (
                      <button
                        type="button"
                        key={`${index}-${step.action}`}
                        className={`${selectedIndex === index ? "is-selected" : ""}${step.action === "clickPoint" ? " is-point" : ""}`}
                        onClick={() => {
                          setSelectedIndex(index);
                          setAddMode(false);
                        }}
                      >
                        <span className="point-studio__step-number">{index + 1}</span>
                        <span><strong>{step.action}</strong><small>{summarize(step)}</small></span>
                        {step.action === "clickPoint" ? <Crosshair size={14} /> : null}
                      </button>
                    )) : (
                      <div className="point-studio__sequence-empty">No steps. Add the first point on the capture.</div>
                    )}
                  </div>
                </section>

                {selectedPoint && selectedIndex !== undefined ? (
                  <section className="point-studio__point-form">
                    <header>
                      <div><Crosshair size={14} /><strong>Selected point · step {selectedIndex + 1}</strong></div>
                      <button type="button" onClick={deleteSelected} aria-label="Delete selected point"><Trash2 size={14} /></button>
                    </header>
                    <label>
                      Label
                      <input
                        value={selectedPoint.label ?? ""}
                        placeholder="Open settings"
                        maxLength={120}
                        onChange={(event) => setSteps((current) => updateClickPoint(current, selectedIndex, { label: event.target.value }))}
                      />
                    </label>
                    <div className="point-studio__coordinates">
                      <label>
                        X
                        <input
                          type="number"
                          min="0"
                          max="1"
                          step="0.001"
                          value={selectedPoint.x}
                          onChange={(event) => setSteps((current) => updateClickPoint(current, selectedIndex, { x: Number(event.target.value) }))}
                        />
                      </label>
                      <label>
                        Y
                        <input
                          type="number"
                          min="0"
                          max="1"
                          step="0.001"
                          value={selectedPoint.y}
                          onChange={(event) => setSteps((current) => updateClickPoint(current, selectedIndex, { y: Number(event.target.value) }))}
                        />
                      </label>
                      <button type="button" onClick={() => moveSelected(-1)} disabled={selectedIndex === 0} title="Move point earlier">
                        <ArrowUp size={14} /> Earlier
                      </button>
                      <button type="button" onClick={() => moveSelected(1)} disabled={selectedIndex === steps.length - 1} title="Move point later">
                        <ArrowDown size={14} /> Later
                      </button>
                    </div>
                  </section>
                ) : null}

                {notice ? (
                  <div
                    className={`point-studio__notice is-${notice.kind}`}
                    role={notice.kind === "error" ? "alert" : "status"}
                  >
                    {notice.kind === "success" ? <CheckCircle2 size={15} /> : notice.kind === "info" ? <RefreshCw size={15} /> : <X size={15} />}
                    <span>{notice.text}</span>
                  </div>
                ) : null}

                <footer className="point-studio__footer">
                  <span>{dirty ? "Unsaved scene changes" : "Scene recipe saved"}</span>
                  <div>
                    <button type="button" onClick={() => void persist()} disabled={!dirty || saving || running}>
                      <Save size={14} /> {saving ? "Saving…" : "Save"}
                    </button>
                    <button type="button" className="is-primary" onClick={() => void saveAndRun()} disabled={saving || running}>
                      <Play size={14} /> {running ? "Capturing…" : dirty ? "Save & run" : "Run shot"}
                    </button>
                  </div>
                </footer>
              </>
            )}
          </aside>
        </div>
      ) : null}
    </>
  );
}
