import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  FileDiff,
  FolderOpen,
  LoaderCircle,
  Play,
  Plus,
  Radar,
  ShieldCheck,
  Terminal,
  X
} from "lucide-react";
import { api } from "../api";
import type {
  LaunchCandidate,
  LaunchFramework,
  LaunchTestResult,
  OnboardingProjectDraft,
  ProjectConfigurationPreview,
  RepositoryInspection
} from "../shared/onboarding";

declare global {
  interface Window {
    photoshootDesktop?: {
      chooseDirectory: () => Promise<string | undefined>;
      platform: string;
    };
  }
}

type Mode = "guided" | "manual" | "register";
type Work = "inspect" | "preview" | "test" | "apply";

function titleFromRepository(value: string): string {
  return value
    .replace(/^@[^/]+\//, "")
    .split(/[-_]+/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function displayJson(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function parseEnvironmentJson(value: string): Record<string, string> | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error("Environment JSON is malformed.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Environment JSON must be an object of string values.");
  }
  for (const [key, entry] of Object.entries(parsed)) {
    if (typeof entry !== "string") throw new Error(`Environment value '${key}' must be a string.`);
  }
  return Object.keys(parsed).length ? parsed as Record<string, string> : undefined;
}

function CandidateCard({
  candidate,
  selected,
  onSelect
}: {
  candidate: LaunchCandidate;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`onboarding-candidate${selected ? " is-selected" : ""}`}
      onClick={onSelect}
      aria-pressed={selected}
    >
      <span className="onboarding-candidate__choice">{selected ? <Check size={13} /> : null}</span>
      <span className="onboarding-candidate__body">
        <span className="onboarding-candidate__title">
          <strong>{candidate.name}</strong>
          <i className={`confidence-${candidate.confidence}`}>{candidate.confidence} · {candidate.score}</i>
        </span>
        <code>{candidate.startCommand || "Connect to an already-running target"}</code>
        <small>{candidate.workingDirectory} · {candidate.readyPath} · {candidate.initialPath}</small>
        {candidate.evidence.slice(0, 3).map((item) => (
          <span className="onboarding-evidence" key={`${item.path}-${item.detail}`}>
            <b>{item.path}</b> {item.detail}
          </span>
        ))}
        {candidate.warnings.map((warning) => (
          <span className="onboarding-warning" key={warning}><AlertTriangle size={12} /> {warning}</span>
        ))}
      </span>
    </button>
  );
}

export function CreateProjectDialog({
  open,
  onClose,
  onCreate,
  onRegister,
  busy
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (input: {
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
  }) => Promise<void>;
  onRegister: (root: string) => Promise<void>;
  busy?: boolean;
}) {
  const [mode, setMode] = useState<Mode>("guided");
  const [root, setRoot] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [framework, setFramework] = useState<LaunchFramework>("custom");
  const [candidateId, setCandidateId] = useState<string>();
  const [candidateFingerprint, setCandidateFingerprint] = useState<string>();
  const [url, setUrl] = useState("http://127.0.0.1:${PHOTOSHOOT_PORT}");
  const [command, setCommand] = useState("");
  const [workingDirectory, setWorkingDirectory] = useState(".");
  const [readyPath, setReadyPath] = useState("/");
  const [initialPath, setInitialPath] = useState("/");
  const [environment, setEnvironment] = useState<Record<string, string>>({});
  const [environmentText, setEnvironmentText] = useState("{}");
  const [inspection, setInspection] = useState<RepositoryInspection>();
  const [preview, setPreview] = useState<ProjectConfigurationPreview>();
  const [trusted, setTrusted] = useState(false);
  const [launchTest, setLaunchTest] = useState<LaunchTestResult>();
  const [working, setWorking] = useState<Work>();
  const [error, setError] = useState<string>();
  const rootInput = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);

  const effectiveBusy = Boolean(busy || working);
  const effectiveBusyRef = useRef(effectiveBusy);
  effectiveBusyRef.current = effectiveBusy;
  const draft = useMemo<OnboardingProjectDraft>(() => ({
    root: root.trim(),
    name: name.trim(),
    description: description.trim() || undefined,
    plan: {
      candidateId,
      candidateFingerprint,
      framework,
      workingDirectory: workingDirectory.trim() || ".",
      startCommand: command.trim() || undefined,
      url: url.trim(),
      readyPath: readyPath.trim() || "/",
      initialPath: initialPath.trim() || "/",
      environment: Object.keys(environment).length ? environment : undefined
    }
  }), [candidateFingerprint, candidateId, command, description, environment, framework, initialPath, name, readyPath, root, url, workingDirectory]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    setError(undefined);
    const timer = window.setTimeout(() => rootInput.current?.focus(), 0);
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !effectiveBusyRef.current) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), details summary, [tabindex]:not([tabindex="-1"])'
      ) ?? []).filter((element) => element.offsetParent !== null);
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
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [onClose, open]);

  if (!open) return null;

  const invalidateReview = (): void => {
    setPreview(undefined);
    setTrusted(false);
    setLaunchTest(undefined);
    setError(undefined);
  };

  const setRootValue = (value: string): void => {
    setRoot(value);
    setInspection(undefined);
    setCandidateId(undefined);
    setCandidateFingerprint(undefined);
    invalidateReview();
  };

  const chooseDirectory = async (): Promise<void> => {
    const selected = await window.photoshootDesktop?.chooseDirectory();
    if (selected) setRootValue(selected);
  };

  const applyCandidate = (candidate: LaunchCandidate): void => {
    setCandidateId(candidate.id);
    setCandidateFingerprint(candidate.candidateFingerprint);
    setFramework(candidate.framework);
    setUrl(candidate.url);
    setCommand(candidate.startCommand ?? "");
    setWorkingDirectory(candidate.workingDirectory);
    setReadyPath(candidate.readyPath);
    setInitialPath(candidate.initialPath);
    setEnvironment(candidate.environment ?? {});
    setEnvironmentText(JSON.stringify(candidate.environment ?? {}, null, 2));
    invalidateReview();
  };

  const inspect = async (): Promise<void> => {
    if (!root.trim()) throw new Error("Repository root is required.");
    setWorking("inspect");
    setError(undefined);
    try {
      const result = await api.inspectRepository(root.trim());
      setInspection(result);
      if (!name.trim()) setName(titleFromRepository(result.repositoryName));
      if (result.candidates[0]) applyCandidate(result.candidates[0]);
      else {
        setCandidateId(undefined);
        setFramework("custom");
      }
    } finally {
      setWorking(undefined);
    }
  };

  const reviewFiles = async (): Promise<ProjectConfigurationPreview> => {
    if (!draft.root) throw new Error("Repository root is required.");
    if (!draft.name) throw new Error("Project name is required.");
    if (!draft.plan.url) throw new Error("Target URL is required.");
    setWorking("preview");
    setError(undefined);
    try {
      const parsedEnvironment = parseEnvironmentJson(environmentText);
      const reviewedDraft: OnboardingProjectDraft = {
        ...draft,
        plan: { ...draft.plan, environment: parsedEnvironment }
      };
      const next = await api.previewOnboarding(reviewedDraft);
      setEnvironment(parsedEnvironment ?? {});
      setInspection(next.inspection);
      setPreview(next);
      setTrusted(false);
      setLaunchTest(undefined);
      return next;
    } finally {
      setWorking(undefined);
    }
  };

  const testPlan = async (): Promise<void> => {
    if (!preview) throw new Error("Review the launch and file plan first.");
    if (!trusted) throw new Error("Accept the exact reviewed plan before testing it.");
    setWorking("test");
    setError(undefined);
    try {
      setLaunchTest(await api.testOnboardingLaunch({
        draft: preview.draft,
        inspectionFingerprint: preview.inspectionFingerprint,
        planFingerprint: preview.planFingerprint,
        trustConfirmed: true
      }));
    } finally {
      setWorking(undefined);
    }
  };

  const applyGuided = async (): Promise<void> => {
    if (!preview) throw new Error("Review the launch and file plan first.");
    if (!trusted) throw new Error("Accept the exact reviewed plan before writing files.");
    if (launchTest && !launchTest.passed) {
      throw new Error("The reviewed launch test failed. Correct and review the plan again before writing files.");
    }
    if (!preview.safeToApply) {
      throw new Error("Existing .photoshoot files conflict with this plan. Register the existing project or revise the plan; default guided onboarding does not overwrite conflicts.");
    }
    setWorking("apply");
    setError(undefined);
    try {
      const result = await api.applyOnboarding({
        draft: preview.draft,
        inspectionFingerprint: preview.inspectionFingerprint,
        planFingerprint: preview.planFingerprint,
        expectedRevision: preview.revision,
        trustConfirmed: true
      });
      await onRegister(result.project.root);
    } finally {
      setWorking(undefined);
    }
  };

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    try {
      setError(undefined);
      if (!root.trim()) throw new Error("Repository root is required.");
      if (mode === "register") {
        await onRegister(root.trim());
        return;
      }
      if (mode === "manual") {
        if (!name.trim()) throw new Error("Project name is required.");
        if (!url.trim()) throw new Error("Target URL is required.");
         const parsedEnvironment = parseEnvironmentJson(environmentText);
         await onCreate({
          root: root.trim(),
          name: name.trim(),
          description: description.trim() || undefined,
          url: url.trim(),
          startCommand: command.trim() || undefined,
          workingDirectory: workingDirectory.trim() || ".",
          readyPath: readyPath.trim() || "/",
          initialPath: initialPath.trim() || "/",
           environment: parsedEnvironment
        });
        return;
      }
      if (!inspection) await inspect();
      else if (!preview) await reviewFiles();
      else await applyGuided();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <div className="dialog-backdrop onboarding-backdrop" role="presentation" onMouseDown={() => !effectiveBusy && onClose()}>
      <section
        ref={dialogRef}
        className="dialog onboarding-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span className="dialog-icon"><Box size={19} /></span>
            <div>
              <h2 id="project-dialog-title">Add repository project</h2>
              <p>Detect, review, test, and save a reproducible local launch contract.</p>
            </div>
          </div>
          <button type="button" className="dialog-close" onClick={onClose} disabled={effectiveBusy} aria-label="Close"><X size={17} /></button>
        </header>

        <div className="dialog-tabs onboarding-tabs">
          <button type="button" className={mode === "guided" ? "is-active" : ""} onClick={() => { setMode("guided"); setError(undefined); }}>Guided setup</button>
          <button type="button" className={mode === "manual" ? "is-active" : ""} onClick={() => { setMode("manual"); setError(undefined); }}>Manual setup</button>
          <button type="button" className={mode === "register" ? "is-active" : ""} onClick={() => { setMode("register"); setError(undefined); }}>Register existing</button>
        </div>

        <form onSubmit={submit}>
          <div className="onboarding-scroll">
            <label className="dialog-field">
              Repository root
              <span className="dialog-path-field">
                <input
                  ref={rootInput}
                  value={root}
                  onChange={(event) => setRootValue(event.target.value)}
                  placeholder={"C:\\Samples\\Demo\\Documents\\GitHub\\my-app"}
                />
                {window.photoshootDesktop ? (
                  <button type="button" onClick={chooseDirectory} title="Choose directory"><FolderOpen size={16} /></button>
                ) : null}
              </span>
            </label>

            {mode === "register" ? (
              <div className="register-explainer">
                <FolderOpen size={18} />
                <div>
                  <strong>Existing configuration</strong>
                  <p>The selected root must contain <code>.photoshoot/project.json</code>. Registration does not modify the repository.</p>
                </div>
              </div>
            ) : null}

            {mode === "guided" ? (
              <>
                <div className="onboarding-section-heading">
                  <span><Radar size={15} /> Repository evidence</span>
                  <button type="button" className="secondary-button compact-button" onClick={() => void inspect().catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))} disabled={effectiveBusy || !root.trim()}>
                    {working === "inspect" ? <LoaderCircle size={14} className="spin" /> : <Radar size={14} />}
                    {inspection ? "Inspect again" : "Inspect repository"}
                  </button>
                </div>

                {inspection ? (
                  <div className="onboarding-inspection">
                    <div className="onboarding-inspection__summary">
                      <span><strong>{inspection.repositoryName}</strong><small>{inspection.packageManager ? `${inspection.packageManager} detected` : "No package-manager lockfile"}</small></span>
                      <span>{inspection.candidates.length} launch candidate{inspection.candidates.length === 1 ? "" : "s"}</span>
                    </div>
                    {inspection.existingConfiguration ? (
                      <p className="onboarding-warning"><AlertTriangle size={13} /> Existing `.photoshoot` configuration detected. Prefer Register existing unless the file preview proves an intentional replacement.</p>
                    ) : null}
                    {inspection.warnings.map((warning) => <p className="onboarding-warning" key={warning}><AlertTriangle size={13} /> {warning}</p>)}
                    <div className="onboarding-candidates" role="list" aria-label="Detected launch candidates">
                      {inspection.candidates.map((candidate) => (
                        <CandidateCard
                          key={candidate.id}
                          candidate={candidate}
                          selected={candidate.id === candidateId}
                          onSelect={() => applyCandidate(candidate)}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="onboarding-muted">Inspection reads bounded repository metadata only. It does not execute a command or write a file.</p>
                )}
              </>
            ) : null}

            {mode !== "register" && (mode === "manual" || inspection) ? (
              <>
                <div className="onboarding-section-heading"><span><Terminal size={15} /> Editable launch plan</span></div>
                <div className="onboarding-grid two-columns">
                  <label className="dialog-field">
                    Project name
                    <input value={name} onChange={(event) => { setName(event.target.value); invalidateReview(); }} placeholder="Accounting Modular" />
                  </label>
                  <label className="dialog-field">
                    Framework
                    <span className="onboarding-select">
                       <select value={framework} onChange={(event) => { setFramework(event.target.value as LaunchFramework); setCandidateId(undefined); setCandidateFingerprint(undefined); invalidateReview(); }}>
                        <option value="vite">Vite</option>
                        <option value="next">Next.js</option>
                        <option value="static-node">Static Node server</option>
                        <option value="streamlit">Streamlit</option>
                        <option value="django">Django</option>
                        <option value="node-script">Node script</option>
                        <option value="custom">Custom</option>
                      </select>
                      <ChevronDown size={14} />
                    </span>
                  </label>
                </div>
                <label className="dialog-field">
                  Description
                  <input value={description} onChange={(event) => { setDescription(event.target.value); invalidateReview(); }} placeholder="Application screenshot project" />
                </label>
                <label className="dialog-field">
                  Start command
                  <textarea value={command} onChange={(event) => { setCommand(event.target.value); invalidateReview(); }} rows={2} placeholder="Leave empty only when the target is already running." />
                  <small>This exact command is shown again before execution. Use <code>{"${PHOTOSHOOT_PORT}"}</code> for an allocated port.</small>
                </label>
                <div className="onboarding-grid two-columns">
                  <label className="dialog-field">
                    Working directory
                    <input value={workingDirectory} onChange={(event) => { setWorkingDirectory(event.target.value); invalidateReview(); }} />
                  </label>
                  <label className="dialog-field">
                    Target URL
                    <input value={url} onChange={(event) => { setUrl(event.target.value); invalidateReview(); }} />
                  </label>
                  <label className="dialog-field">
                    Readiness path
                    <input value={readyPath} onChange={(event) => { setReadyPath(event.target.value); invalidateReview(); }} />
                  </label>
                  <label className="dialog-field">
                    Initial scene route
                    <input value={initialPath} onChange={(event) => { setInitialPath(event.target.value); invalidateReview(); }} />
                  </label>
                </div>

                 <div className="onboarding-environment">
                   <div className="onboarding-section-heading">
                     <span>Environment JSON</span>
                   </div>
                   <textarea
                     aria-label="Environment JSON"
                     value={environmentText}
                     onChange={(event) => { setEnvironmentText(event.target.value); invalidateReview(); }}
                     rows={5}
                     spellCheck={false}
                   />
                   <small>Use a JSON object of string values. Repository secrets are not inferred.</small>
                 </div>
              </>
            ) : null}

            {mode === "guided" && inspection ? (
              <>
                <div className="onboarding-section-heading">
                  <span><FileDiff size={15} /> Repository write preview</span>
                  <button type="button" className="secondary-button compact-button" onClick={() => void reviewFiles().catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))} disabled={effectiveBusy}>
                    {working === "preview" ? <LoaderCircle size={14} className="spin" /> : <FileDiff size={14} />}
                     Review exact plan
                  </button>
                </div>
                 {preview ? (
                   <div className="onboarding-file-plan">
                     <div className="onboarding-fingerprints" aria-label="Exact reviewed fingerprints">
                       <span><b>Inspection</b><code>{preview.inspectionFingerprint}</code></span>
                       <span><b>Plan</b><code>{preview.planFingerprint}</code></span>
                       <span><b>File revision</b><code>{preview.revision}</code></span>
                     </div>
                     {preview.files.map((file) => (
                      <details key={file.path} className={`onboarding-file is-${file.status}`} open={file.status === "conflict"}>
                        <summary><span>{file.path}</span><b>{file.status}</b></summary>
                        <div className={file.currentValue === undefined ? "" : "onboarding-diff"}>
                          {file.currentValue !== undefined ? <div><small>Current</small><pre>{displayJson(file.currentValue)}</pre></div> : null}
                          <div><small>Proposed</small><pre>{displayJson(file.value)}</pre></div>
                        </div>
                      </details>
                    ))}
                    {!preview.safeToApply ? <p className="dialog-error">Conflicting files are blocked in the default guided flow.</p> : null}
                    <label className="onboarding-trust">
                      <input type="checkbox" checked={trusted} onChange={(event) => { setTrusted(event.target.checked); setLaunchTest(undefined); }} />
                       <span><ShieldCheck size={16} /><b>I reviewed and accept this exact launch and file plan.</b><small>Editing any field invalidates the previous review. One exact reviewed fingerprint may be used for the optional launch test and subsequent apply while every field and repository input remains unchanged.</small></span>
                    </label>
                    <div className="onboarding-test-row">
                      <button type="button" className="secondary-button" onClick={() => void testPlan().catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))} disabled={effectiveBusy || !trusted}>
                        {working === "test" ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}
                         {"Test launch & cleanup"}
                      </button>
                      {launchTest ? (
                        <span className={launchTest.passed ? "onboarding-test is-pass" : "onboarding-test is-fail"}>
                          {launchTest.passed ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                          {launchTest.passed ? `Ready in ${launchTest.durationMs}ms · ${launchTest.cleanup}` : launchTest.error}
                        </span>
                      ) : null}
                    </div>
                    {launchTest?.logTail.length ? <details className="onboarding-logs"><summary>Target log tail</summary><pre>{launchTest.logTail.join("\n")}</pre></details> : null}
                  </div>
                ) : <p className="onboarding-muted">Review generates the exact starter manifests without writing them.</p>}
              </>
            ) : null}

            {error ? <p className="dialog-error" role="alert">{error}</p> : null}
          </div>

          <footer>
            <button type="button" className="secondary-button" onClick={onClose} disabled={effectiveBusy}>Cancel</button>
            <button type="submit" className="primary-button" disabled={effectiveBusy || (mode === "guided" && Boolean(preview && (!preview.safeToApply || !trusted || (launchTest && !launchTest.passed))))}>
              {working ? <LoaderCircle size={15} className="spin" /> : mode === "guided" && !inspection ? <Radar size={15} /> : <Plus size={15} />}
              {working === "inspect" ? "Inspecting…"
                : working === "preview" ? "Preparing preview…"
                  : working === "apply" ? "Writing project…"
                    : busy ? "Adding…"
                      : mode === "register" ? "Register project"
                        : mode === "manual" ? "Create project"
                          : !inspection ? "Inspect repository"
                            : !preview ? "Review file plan"
                              : "Create reviewed project"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
