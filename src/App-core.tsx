import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Aperture,
  Camera,
  ChevronRight,
  CircleHelp,
  FolderGit2,
  History,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  TerminalSquare
} from "lucide-react";
import { api, type SerializedRunReport } from "./api";
import type {
  LoadedProject,
  NormalizedRect,
  SceneManifest,
  ShotManifest,
  StudioSnapshot
} from "./shared/types";
import { APP_VERSION } from "./shared/version";
import { Logo } from "./components/Logo";
import { IconButton } from "./components/Icons";
import { ProjectRail } from "./components/ProjectRail";
import { FrameEditor, type StageAsset } from "./components/FrameEditor";
import { ShotInspector } from "./components/ShotInspector";
import { ChangeMetric, StatusPill } from "./components/Status";
import { RunHistory } from "./components/RunHistory";
import { ProjectManager } from "./components/ProjectManager";
import { SettingsView } from "./components/SettingsView";
import { CreateProjectDialog } from "./components/CreateProjectDialog";
import { ToastStack, type ToastState } from "./components/Toast";
import { NativeTargetReview } from "./components/NativeTargetReview";

const RecorderStudio = lazy(() => import("./components/RecorderStudio"));

type AppView = "studio" | "runs" | "projects" | "settings";

function latestRunForShot(runs: SerializedRunReport[], projectId?: string, shotId?: string) {
  return runs.find((run) => run.projectId === projectId && run.shotId === shotId);
}

function formatRunTime(value?: string): string {
  if (!value) return "No takes yet";
  const date = new Date(value);
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(
    Math.round((date.getTime() - Date.now()) / 60000),
    "minute"
  );
}

export default function App() {
  const [view, setView] = useState<AppView>("studio");
  const [snapshot, setSnapshot] = useState<StudioSnapshot>();
  const [project, setProject] = useState<LoadedProject>();
  const [runs, setRuns] = useState<SerializedRunReport[]>([]);
  const [selectedShotId, setSelectedShotId] = useState<string>();
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [asset, setAsset] = useState<StageAsset>("final");
  const [baselineUrl, setBaselineUrl] = useState<string>();
  const [frameRect, setFrameRect] = useState<NormalizedRect>();
  const [dirtyFrame, setDirtyFrame] = useState(false);
  const [loading, setLoading] = useState(true);
  const [runningShotId, setRunningShotId] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [projectDialog, setProjectDialog] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [nativeReviewed, setNativeReviewed] = useState(false);
  const [toasts, setToasts] = useState<ToastState[]>([]);

  const notify = useCallback((kind: ToastState["kind"], title: string, detail?: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((current) => [...current, { id, kind, title, detail }]);
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 5200);
  }, []);

  const refresh = useCallback(async (projectId?: string) => {
    const [nextSnapshot, nextRuns] = await Promise.all([
      api.snapshot(projectId),
      api.runs(100)
    ]);
    setSnapshot(nextSnapshot);
    setProject(nextSnapshot.selected);
    setRuns(nextRuns);
    const nextShot = nextSnapshot.selected?.shots.find((shot) => shot.id === selectedShotId)
      ?? nextSnapshot.selected?.shots[0];
    setSelectedShotId(nextShot?.id);
    if (nextShot) {
      const latest = latestRunForShot(nextRuns, nextSnapshot.selected?.manifest.id, nextShot.id);
      setSelectedRunId((current) => nextRuns.some((run) => run.id === current) ? current : latest?.id);
    }
  }, [selectedShotId]);

  useEffect(() => {
    refresh()
      .catch((error) => notify("error", "Studio failed to load", error instanceof Error ? error.message : String(error)))
      .finally(() => setLoading(false));
  }, []);

  const selectedShot = project?.shots.find((shot) => shot.id === selectedShotId) ?? project?.shots[0];
  const nativeProject = project?.manifest.target.kind === "windows";
  const selectedRun = runs.find((run) => run.id === selectedRunId)
    ?? latestRunForShot(runs, project?.manifest.id, selectedShot?.id);
  const shotRuns = useMemo(
    () => runs.filter((run) => run.projectId === project?.manifest.id && run.shotId === selectedShot?.id),
    [project?.manifest.id, runs, selectedShot?.id]
  );
  const shotStatuses = useMemo(() => {
    const result: Record<string, "ready" | "changed" | "failed" | "never-run"> = {};
    for (const shot of project?.shots ?? []) {
      const latest = latestRunForShot(runs, project?.manifest.id, shot.id);
      result[shot.id] = !latest
        ? "never-run"
        : latest.status === "passed"
          ? "ready"
          : latest.status;
    }
    return result;
  }, [project?.manifest.id, project?.shots, runs]);

  const loadBaseline = useCallback(async () => {
    if (!project || !selectedShot) {
      setBaselineUrl(undefined);
      return;
    }
    try {
      const baseline = await api.baseline(project.manifest.id, selectedShot.id);
      setBaselineUrl(baseline.url);
    } catch {
      setBaselineUrl(undefined);
    }
  }, [project, selectedShot]);

  useEffect(() => {
    void loadBaseline();
    setDirtyFrame(false);
    setFrameRect(undefined);
  }, [loadBaseline]);


  useEffect(() => {
    if (view !== "runs") return;
    const run = runs.find((item) => item.id === selectedRunId);
    if (!run) return;
    api.baseline(run.projectId, run.shotId)
      .then((baseline) => setBaselineUrl(baseline.url))
      .catch(() => setBaselineUrl(undefined));
  }, [runs, selectedRunId, view]);

  useEffect(() => {
    if (!selectedRun && shotRuns[0]) setSelectedRunId(shotRuns[0].id);
  }, [selectedRun, shotRuns]);

  const imageUrl = (() => {
    if (asset === "baseline") return baselineUrl;
    if (!selectedRun) return undefined;
    return selectedRun.artifactUrls[asset];
  })();

  const selectProject = async (projectId: string): Promise<void> => {
    setLoading(true);
    setNativeReviewed(false);
    setRecorderOpen(false);
    try {
      await refresh(projectId);
      setSelectedRunId(undefined);
      setAsset("final");
    } catch (error) {
      notify("error", "Could not open project", error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  const selectShot = (shotId: string): void => {
    setSelectedShotId(shotId);
    const latest = latestRunForShot(runs, project?.manifest.id, shotId);
    setSelectedRunId(latest?.id);
    setAsset("final");
    setDirtyFrame(false);
    setFrameRect(undefined);
  };

  const runShot = async (shot = selectedShot): Promise<void> => {
    if (!project || !shot) return;
    if (project.manifest.target.kind === "windows" && !nativeReviewed) {
      notify("error", "Review a native window first", "Use Find windows, review the intended match, then run the shot.");
      return;
    }
    setRunningShotId(shot.id);
    setAsset("final");
    try {
      const report = await api.runShot(project.manifest.id, shot.id);
      if (project.manifest.target.kind === "windows" && report.status === "failed" &&
        /REVIEW_|IDENTITY_|MINIMIZED|PROTECTED|HIGHER_INTEGRITY|CLOAKED|NOT_VISIBLE|WINDOW_BOUNDS_CHANGED/.test(report.error ?? "")) {
        setNativeReviewed(false);
      }
      await refresh(project.manifest.id);
      setSelectedShotId(shot.id);
      setSelectedRunId(report.id);
      notify(
        report.status === "failed" ? "error" : "success",
        report.status === "passed" ? "Take completed" : report.status === "changed" ? "Visual change detected" : "Capture failed",
        report.error ?? `${(report.comparison.changedRatio * 100).toFixed(3)}% difference from the approved take.`
      );
    } catch (error) {
      if (project.manifest.target.kind === "windows") setNativeReviewed(false);
      notify("error", "Capture could not run", error instanceof Error ? error.message : String(error));
    } finally {
      setRunningShotId(undefined);
    }
  };

  const runPack = async (packId: string): Promise<void> => {
    if (!project) return;
    if (project.manifest.target.kind === "windows" && !nativeReviewed) {
      notify("error", "Review a native window first", "A pack can run only after this native target is explicitly reviewed.");
      return;
    }
    const pack = project.packs.find((item) => item.id === packId);
    setRunningShotId(`pack:${packId}`);
    try {
      const reports = await api.runPack(project.manifest.id, packId);
      if (project.manifest.target.kind === "windows" && reports.some((report) =>
        report.status === "failed" && /REVIEW_|IDENTITY_|MINIMIZED|PROTECTED|HIGHER_INTEGRITY|CLOAKED|NOT_VISIBLE|WINDOW_BOUNDS_CHANGED/.test(report.error ?? ""))) {
        setNativeReviewed(false);
      }
      await refresh(project.manifest.id);
      if (reports[0]) {
        setSelectedShotId(reports[0].shotId);
        setSelectedRunId(reports[0].id);
      }
      const failed = reports.filter((report) => report.status === "failed").length;
      const changed = reports.filter((report) => report.status === "changed").length;
      notify(
        failed ? "error" : "success",
        `${pack?.name ?? "Pack"} finished`,
        `${reports.length} take${reports.length === 1 ? "" : "s"} · ${changed} changed · ${failed} failed`
      );
    } catch (error) {
      if (project.manifest.target.kind === "windows") setNativeReviewed(false);
      notify("error", "Pack could not run", error instanceof Error ? error.message : String(error));
    } finally {
      setRunningShotId(undefined);
    }
  };

  const saveRecipe = async (shot: ShotManifest, scene: SceneManifest): Promise<void> => {
    if (!project) return;
    setSaving(true);
    try {
      await Promise.all([
        api.saveShot(project.manifest.id, shot),
        api.saveScene(project.manifest.id, scene)
      ]);
      await refresh(project.manifest.id);
      setSelectedShotId(shot.id);
      setDirtyFrame(false);
      setFrameRect(undefined);
      notify("success", "Recipe saved", `${shot.name} and ${scene.name} were written to .photoshoot.`);
    } catch (error) {
      notify("error", "Recipe was not saved", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const approveRun = async (run: SerializedRunReport): Promise<void> => {
    setApproving(true);
    try {
      const result = await api.approve(run.id);
      setBaselineUrl(result.baselineUrl);
      notify("success", "Take approved", result.destination);
      await loadBaseline();
    } catch (error) {
      notify("error", "Take was not approved", error instanceof Error ? error.message : String(error));
    } finally {
      setApproving(false);
    }
  };

  const rerunReport = async (run: SerializedRunReport): Promise<void> => {
    setRunningShotId(run.shotId);
    try {
      const report = await api.runShot(run.projectId, run.shotId);
      await refresh(run.projectId);
      setSelectedShotId(run.shotId);
      setSelectedRunId(report.id);
      notify(
        report.status === "failed" ? "error" : "success",
        report.status === "passed" ? "Take completed" : report.status === "changed" ? "Visual change detected" : "Capture failed",
        report.error
      );
    } catch (error) {
      notify("error", "Capture could not run", error instanceof Error ? error.message : String(error));
    } finally {
      setRunningShotId(undefined);
    }
  };

  const createProject = async (input: Parameters<typeof api.createProject>[0]): Promise<void> => {
    setProjectBusy(true);
    try {
      const created = await api.createProject(input) as { id: string };
      await refresh(created.id);
      setProjectDialog(false);
      notify("success", "Project created", "Starter scene, hero shot, and release pack were written to the repository.");
    } finally {
      setProjectBusy(false);
    }
  };

  const registerProject = async (root: string): Promise<void> => {
    setProjectBusy(true);
    try {
      const registered = await api.register(root);
      await refresh(registered.manifest.id);
      setProjectDialog(false);
      notify("success", "Repository registered", registered.manifest.name);
    } finally {
      setProjectBusy(false);
    }
  };

  const unregisterProject = async (projectId: string): Promise<void> => {
    try {
      await api.unregister(projectId);
      await refresh();
      notify("success", "Project unregistered", "Repository files were not deleted.");
    } catch (error) {
      notify("error", "Project could not be unregistered", error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    const keyboard = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void runShot();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setView("studio");
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [project, selectedShot, nativeReviewed]);

  if (loading && !snapshot) {
    return (
      <div className="boot-screen">
        <Logo />
        <span className="boot-aperture"><Aperture size={22} /></span>
        <p>Loading repository studio</p>
      </div>
    );
  }

  return (
    <div className={`app-shell view-${view}`}>
      <aside className="app-nav">
        <Logo compact />
        <nav>
          <IconButton icon={Camera} label="Studio" active={view === "studio"} onClick={() => setView("studio")} />
          <IconButton icon={History} label="Takes" active={view === "runs"} onClick={() => setView("runs")} badge={runs.filter((run) => run.status === "changed").length || undefined} />
          <IconButton icon={FolderGit2} label="Projects" active={view === "projects"} onClick={() => setView("projects")} />
          <IconButton icon={Settings} label="Settings" active={view === "settings"} onClick={() => setView("settings")} />
        </nav>
        <div className="app-nav__bottom">
          <IconButton icon={TerminalSquare} label="Agent interfaces" />
          <IconButton icon={CircleHelp} label="Documentation" />
          <span className="version-mark">v{APP_VERSION}</span>
        </div>
      </aside>

      {view === "studio" ? (
        <ProjectRail
          projects={snapshot?.projects ?? []}
          project={project}
          selectedShotId={selectedShot?.id}
          onProjectChange={selectProject}
          onShotChange={selectShot}
          onRunPack={(id) => void runPack(id)}
          onCreateProject={() => setProjectDialog(true)}
          shotStatuses={shotStatuses}
        />
      ) : null}

      <main className="app-main">
        <header className="topbar">
          <div className="breadcrumbs">
            <span>{view === "studio" ? project?.manifest.name : "Repo Photoshoot"}</span>
            <ChevronRight size={13} />
            <strong>
              {view === "studio" ? selectedShot?.name
                : view === "runs" ? "Capture history"
                  : view === "projects" ? "Projects"
                    : "Runtime settings"}
            </strong>
          </div>
          <div className="topbar__actions">
            {view === "studio" && selectedRun ? (
              <div className="last-take">
                <StatusPill status={selectedRun.status} />
                <ChangeMetric ratio={selectedRun.comparison.changedRatio} />
                <span>{formatRunTime(selectedRun.finishedAt)}</span>
              </div>
            ) : null}
            {view === "studio" ? (
              <>
                <button type="button" className="secondary-button compact-button" onClick={() => setProjectDialog(true)}>
                  <Plus size={14} />
                  Project
                </button>
                <button
                  type="button"
                  className="secondary-button compact-button"
                  disabled={!project || Boolean(runningShotId) || nativeProject}
                  title={nativeProject ? "Native interaction recording is deferred to the UI Automation milestone." : undefined}
                  onClick={() => setRecorderOpen(true)}
                >Record workflow</button>
                <button
                  type="button"
                  className="primary-button run-button"
                  onClick={() => void runShot()}
                  disabled={!selectedShot || Boolean(runningShotId) || Boolean(nativeProject && !nativeReviewed)}
                  title={nativeProject && !nativeReviewed ? "Review a native window before capture." : undefined}
                >
                  {runningShotId ? <RefreshCw size={15} className="spin" /> : <Play size={15} fill="currentColor" />}
                  {runningShotId ? "Capturing…" : "Run shot"}
                  <kbd>⌘↵</kbd>
                </button>
              </>
            ) : null}
          </div>
        </header>

        {view === "studio" && project && selectedShot ? (
          <div className={`studio-workspace ${nativeProject ? "has-native-review" : ""}`}>
            {nativeProject ? (
              <NativeTargetReview
                projectId={project.manifest.id}
                reviewed={nativeReviewed}
                onReviewChange={setNativeReviewed}
                onNotice={notify}
              />
            ) : null}
            <div className="studio-layout">
              <FrameEditor
                shot={selectedShot}
                imageUrl={imageUrl}
                asset={asset}
                onAssetChange={setAsset}
                onFrameChange={(rect) => {
                  setFrameRect(rect);
                  setDirtyFrame(true);
                }}
                running={runningShotId === selectedShot.id}
              />
              <ShotInspector
                project={project}
                shot={selectedShot}
                frameRect={frameRect}
                dirtyFrame={dirtyFrame}
                onSave={saveRecipe}
                saving={saving}
              />
            </div>
          </div>
        ) : null}

        {view === "studio" && (!project || !selectedShot) ? (
          <div className="workspace-empty">
            <span><Sparkles size={28} /></span>
            <h2>Build your first shot recipe</h2>
            <p>Register a repository, define how its application starts, and capture a reproducible release image.</p>
            <button type="button" className="primary-button" onClick={() => setProjectDialog(true)}>
              <FolderGit2 size={15} /> Add repository
            </button>
          </div>
        ) : null}

        {view === "runs" ? (
          <RunHistory
            runs={runs}
            selectedRunId={selectedRunId}
            baselineUrl={baselineUrl}
            onSelect={setSelectedRunId}
            onApprove={(run) => void approveRun(run)}
            onRerun={(run) => void rerunReport(run)}
            approving={approving}
            running={Boolean(runningShotId)}
          />
        ) : null}

        {view === "projects" ? (
          <ProjectManager
            projects={snapshot?.projects ?? []}
            selected={project}
            onSelect={(id) => void selectProject(id)}
            onCreate={() => setProjectDialog(true)}
            onUnregister={(id) => void unregisterProject(id)}
          />
        ) : null}

        {view === "settings" && snapshot ? (
          <SettingsView {...snapshot.settings} />
        ) : null}
      </main>

      {recorderOpen && project ? <Suspense fallback={<p role="status">Opening recorder…</p>}><RecorderStudio project={project} onClose={() => { setRecorderOpen(false); void refresh(project.manifest.id); }} onSaved={() => void refresh(project.manifest.id)} /></Suspense> : null}
      <CreateProjectDialog
        open={projectDialog}
        onClose={() => setProjectDialog(false)}
        onCreate={createProject}
        onRegister={registerProject}
        busy={projectBusy}
      />
      <ToastStack items={toasts} dismiss={(id) => setToasts((current) => current.filter((toast) => toast.id !== id))} />
    </div>
  );
}
