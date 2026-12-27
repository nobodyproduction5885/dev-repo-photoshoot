import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { LoadedProject, ShotStep } from "../shared/types";
import type { RecordingPlan, RecordingSavePreview, RecordingSnapshot, SequenceEdit } from "../shared/recording";
import { PointCanvas } from "./PointCanvas";
import "../recorder.css";

const actions: ShotStep["action"][] = ["click", "fill", "select", "press", "goto", "scroll", "waitFor", "wait", "hover", "clickPoint"];
const initial: ShotStep = { action: "click", selector: "" };
function description(step: ShotStep): string {
  if (step.action === "clickPoint") return step.label || "Click point";
  if (step.action === "goto") return "Go to " + step.path;
  if (step.action === "wait") return "Wait " + step.milliseconds + "ms";
  return step.action + ("selector" in step && step.selector ? " · " + step.selector : "");
}
function defaultStep(action: ShotStep["action"]): ShotStep {
  if (action === "goto") return { action, path: "/" };
  if (action === "wait") return { action, milliseconds: 500 };
  if (action === "clickPoint") return { action, x: 0.5, y: 0.5, label: "Open detail" };
  if (action === "fill" || action === "select") return { action, selector: "", value: "" };
  if (action === "press") return { action, selector: "", key: "Enter" };
  if (action === "scroll") return { action, y: 500 };
  if (action === "waitFor") return { action, selector: "", state: "visible", timeoutMs: 8000 };
  return { action, selector: "" };
}

export default function RecorderStudio({ project, onClose, onSaved }: { project: LoadedProject; onClose: () => void; onSaved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sceneId, setSceneId] = useState(project.scenes[0]?.id ?? "");
  const [plan, setPlan] = useState<RecordingPlan>();
  const [trusted, setTrusted] = useState(false);
  const [session, setSession] = useState<RecordingSnapshot>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<ShotStep>(initial);
  const [reviewed, setReviewed] = useState(false);
  const [candidateId, setCandidateId] = useState("");
  const [inspectSelector, setInspectSelector] = useState("");
  const [selected, setSelected] = useState<number>();
  const [checkpointName, setCheckpointName] = useState("Reader");
  const [packId, setPackId] = useState("recorded-workflow");
  const [mobile, setMobile] = useState(true);
  const [savePreview, setSavePreview] = useState<RecordingSavePreview>();
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const frame = session?.frame;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!session) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [Boolean(session)]);
  async function work(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setNotice("");
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); setReviewed(false); }
    finally { setBusy(false); }
  }
  function update(next: RecordingSnapshot) {
    setSession(next); setReviewed(false); setCandidateId(""); setSavePreview(undefined); setSaveConfirmed(false); setOverwrite(false);
    if (next.previewNotice) setNotice(next.previewNotice);
    if (next.failure) setNotice("Replay stopped at step " + (next.failure.stepIndex + 1) + ". " + next.failure.message);
  }
  async function close() {
    if (busy) return;
    if (session?.dirty && !window.confirm("Discard the unsaved recording and stop its target?")) return;
    await work(async () => { if (session) await api.stopRecording(session.id); onClose(); });
  }
  async function inspect(input: { x?: number; y?: number; selector?: string }) {
    if (!session || !frame) return;
    await work(async () => {
      const next = await api.inspectRecording(session.id, { ...input, frameRevision: frame.revision });
      update(next);
      const candidate = next.inspection?.candidates.find(item => item.actionable);
      if (candidate) { setCandidateId(candidate.id); setDraft({ action: "click", selector: candidate.selector }); }
    });
  }
  function edit(change: SequenceEdit) {
    if (session) void work(async () => update(await api.editRecording(session.id, session.sequenceRevision, change)));
  }
  function changeDraft(next: ShotStep) { setDraft(next); setReviewed(false); }
  const patchDraft = (patch: Record<string, unknown>) => changeDraft({ ...draft, ...patch } as ShotStep);
  const selector = "selector" in draft ? draft.selector ?? "" : "";
  const selectedStep = selected === undefined ? undefined : session?.steps[selected];
  const pointMode = draft.action === "clickPoint";
  const hasPoints = Boolean(session?.steps.some(entry => entry.step.action === "clickPoint"));
  const canRepairPoint = pointMode && selected !== undefined && session?.appliedThrough === selected;
  const overwriteNeeded = savePreview?.files.some(file => file.current !== null && file.current !== file.proposed);

  return <dialog className="recorder-dialog" ref={dialog} aria-labelledby="recorder-title" onCancel={event => { event.preventDefault(); void close(); }}>
    <header className="recorder-header"><div><span className="eyebrow">Workflow authoring</span><h2 id="recorder-title">Semantic recorder</h2><p>{project.manifest.name} · {session ? "Transient browser session" : "Review the launch before starting"}</p></div>
      <button onClick={() => void close()} disabled={busy} aria-label="Close recorder">Close</button></header>
    {notice ? <p className="recorder-notice" role="alert">{notice}</p> : null}
    {!session ? <div className="recorder-start">
      <label>Scene<select aria-label="Recording scene" value={sceneId} onChange={event => { setSceneId(event.target.value); setPlan(undefined); setTrusted(false); }}>{project.scenes.map(scene => <option value={scene.id} key={scene.id}>{scene.name}</option>)}</select></label>
      <button disabled={busy || !sceneId} onClick={() => void work(async () => { setPlan(await api.recordingPlan(project.manifest.id, sceneId)); setTrusted(false); })}>Review launch plan</button>
      {plan ? <><dl><dt>Working directory</dt><dd>{plan.root} / {plan.target.workingDirectory || "."}</dd><dt>Command</dt><dd><code>{plan.target.startCommand}</code></dd><dt>Target URL</dt><dd>{plan.target.url}</dd><dt>Readiness</dt><dd>{plan.target.readyPath || "/"}</dd><dt>Initial route</dt><dd>{project.scenes.find(scene => scene.id === sceneId)?.path}</dd><dt>Viewport</dt><dd>{plan.viewport.width} × {plan.viewport.height}</dd></dl>
        {plan.target.environment ? <pre>{JSON.stringify(plan.target.environment, null, 2)}</pre> : null}
        <details><summary>Inspection, plan, and file fingerprints</summary><pre>{JSON.stringify({ inspection: plan.inspectionFingerprint, plan: plan.planFingerprint, files: plan.fileRevision }, null, 2)}</pre></details>
        <label className="recorder-check"><input type="checkbox" checked={trusted} onChange={event => setTrusted(event.target.checked)} />I authorize this launch command and its restarts for this recording session.</label>
        <button className="primary-button" disabled={!trusted || busy} onClick={() => void work(async () => update(await api.startRecording({ projectId: plan.projectId, sceneId: plan.sceneId, viewport: plan.viewport, trustConfirmed: true, inspectionFingerprint: plan.inspectionFingerprint, planFingerprint: plan.planFingerprint, fileRevision: plan.fileRevision })))}>Start recording session</button>
      </> : <p>Registration identifies a project. Starting a session requires your authorization of its current launch plan.</p>}
    </div> : <div className="recorder-body">
      <section className="recorder-preview"><div className="recorder-toolbar"><h3>{pointMode ? "Point Studio fallback" : "Virtual preview"}</h3><button disabled={busy} onClick={() => void work(async () => update(await api.recordingPreview(session.id)))}>Refresh preview</button></div>
        <p>{frame?.route} · Frame {frame?.revision} · {session.viewport.width} × {session.viewport.height}</p>
        <PointCanvas image={frame?.image} alt="Current recording preview" viewport={session.viewport} placing={!busy}
          points={pointMode ? [{ ...draft, index: 0 }] : []} selected={0}
          onPlace={point => { if (pointMode) patchDraft(point); else void inspect(point); }}
          onMove={(_index, point) => { if (pointMode && !busy) patchDraft(point); }} />
        <p>{pointMode ? "Place the fallback on this state immediately before the action. Camera framing stays separate." : "Select an element in the image to inspect semantic selectors. Input values are masked."}</p>
        <div className="recorder-toolbar"><input aria-label="Inspect selector" value={inspectSelector} placeholder="Or inspect a known selector" onChange={event => setInspectSelector(event.target.value)} /><button disabled={busy || !inspectSelector} onClick={() => void inspect({ selector: inspectSelector })}>Inspect element</button></div>
        {session.failure ? <details open><summary>Replay failure at step {session.failure.stepIndex + 1}</summary><pre>{JSON.stringify(session.failure, null, 2)}</pre></details> : null}
        <div className="recorder-toolbar"><button disabled={busy} onClick={() => void work(async () => update(await api.replayRecording(session.id, session.sequenceRevision, session.steps.length)))}>Restart and replay all</button><button disabled={busy} onClick={() => void work(async () => update(await api.replayRecording(session.id, session.sequenceRevision, 0)))}>Replay clean start</button></div>
        <h3>Deliberate shot checkpoints</h3>
        <div className="recorder-toolbar"><input aria-label="Checkpoint name" value={checkpointName} onChange={event => setCheckpointName(event.target.value)} /><button disabled={busy || !checkpointName || session.appliedThrough === null || Boolean(session.previewNotice)} onClick={() => void work(async () => update(await api.checkpointRecording(session.id, session.sequenceRevision, { id: checkpointName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), name: checkpointName })))}>Mark checkpoint</button></div>
        <ul>{session.checkpoints.map(checkpoint => <li key={checkpoint.id}>{checkpoint.name} · through step {checkpoint.through} · {checkpoint.valid ? "Ready" : "Prefix changed — mark again"}</li>)}</ul>
        <div className="recorder-toolbar"><label>Pack ID<input aria-label="Pack ID" value={packId} onChange={event => { setPackId(event.target.value); setSavePreview(undefined); }} /></label><label className="recorder-check"><input type="checkbox" checked={mobile && !hasPoints} disabled={hasPoints} onChange={event => { setMobile(event.target.checked); setSavePreview(undefined); }} />Include mobile result</label></div>
        {hasPoints ? <p>Record point fallbacks separately at each viewport. This pack uses the reviewed viewport.</p> : null}
        <button disabled={busy} onClick={() => void work(async () => { setSavePreview(await api.previewRecordingSave(session.id, session.sequenceRevision, session.checkpoints.length ? { id: packId, name: "Recorded workflow", includeMobile: mobile && !hasPoints } : undefined)); setSaveConfirmed(false); setOverwrite(false); })}>Preview scene and pack files</button>
        <p>{session.dirty ? "Unsaved changes" : "Saved"} · {session.steps.length} steps · Stop closes the browser and owned target.</p>
        <button disabled={busy} onClick={() => void close()}>Stop recording</button>
      </section>
      <section className="recorder-editor">
        <h3>Inspect and choose</h3>
        {session.inspection?.sensitive ? <p role="alert">Sensitive field. Recording is blocked; use a public fixture.</p> : null}
        <div className="recorder-candidates">{session.inspection?.candidates.map(candidate => <label key={candidate.id} className="recorder-candidate"><input type="radio" name="selector-candidate" checked={candidateId === candidate.id} disabled={busy || !candidate.actionable} onChange={() => { setCandidateId(candidate.id); patchDraft({ selector: candidate.selector }); }} /><span><code>{candidate.selector}</code><small>{candidate.kind} · {candidate.confidence} · {candidate.count} matches</small>{candidate.warning ? <small>{candidate.warning}</small> : null}</span></label>) ?? <p>Select an element to see ranked selectors.</p>}</div>
        <h3>Review interaction</h3>
        <label>Action<select aria-label="Recorder action" value={draft.action} onChange={event => { const next = defaultStep(event.target.value as ShotStep["action"]); changeDraft("selector" in next ? { ...next, selector } : next); }}>{actions.map(action => <option key={action}>{action}</option>)}</select></label>
        {"selector" in draft ? <label>Selector<input aria-label="Action selector" value={selector} onChange={event => { setCandidateId(""); patchDraft({ selector: event.target.value }); }} /></label> : null}
        {draft.action === "fill" || draft.action === "select" ? <label>Value<input aria-label="Action value" autoComplete="off" value={draft.value} onChange={event => patchDraft({ value: event.target.value })} /></label> : null}
        {draft.action === "goto" ? <label>Relative route<input aria-label="Action route" value={draft.path} onChange={event => patchDraft({ path: event.target.value })} /></label> : null}
        {draft.action === "press" ? <label>Key<input aria-label="Action key" value={draft.key} onChange={event => patchDraft({ key: event.target.value })} /></label> : null}
        {draft.action === "scroll" ? <label>Vertical distance<input aria-label="Scroll distance" type="number" value={draft.y} onChange={event => patchDraft({ y: Number(event.target.value) })} /></label> : null}
        {draft.action === "wait" ? <label>Milliseconds<input aria-label="Wait milliseconds" type="number" value={draft.milliseconds} onChange={event => patchDraft({ milliseconds: Number(event.target.value) })} /></label> : null}
        {draft.action === "waitFor" ? <><label>Expected state<select aria-label="Wait state" value={draft.state ?? "visible"} onChange={event => patchDraft({ state: event.target.value })}>{["visible", "hidden", "attached", "detached"].map(state => <option key={state}>{state}</option>)}</select></label><label>Timeout in milliseconds<input aria-label="Wait timeout" type="number" value={draft.timeoutMs ?? 8000} onChange={event => patchDraft({ timeoutMs: Number(event.target.value) })} /></label></> : null}
        {pointMode ? <label>Action label<input aria-label="Point action label" value={draft.label ?? ""} onChange={event => patchDraft({ label: event.target.value })} /><small>{draft.x.toFixed(4)}, {draft.y.toFixed(4)} · frame {frame?.revision}</small></label> : null}
        <label className="recorder-check"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />{draft.action === "hover" ? "Enable and execute this deliberate hover." : "I reviewed this interaction on the current preview."}</label>
        <button className="primary-button" disabled={busy || !reviewed || Boolean(session.previewNotice) || session.appliedThrough !== session.steps.length} onClick={() => void work(async () => update(await api.interactRecording(session.id, { frameRevision: frame!.revision, sequenceRevision: session.sequenceRevision, reviewed: true, step: draft, inspectionId: session.inspection?.id, candidateId, enableHover: draft.action === "hover" })))}>Execute reviewed action</button>
        <h3>Editable scene sequence</h3><p>Choose a step to edit, reorder, or replay its prefix from a clean start.</p>
        <ol className="recorder-sequence">{session.steps.map((entry, index) => <li key={entry.id}><button className={selected === index ? "selected" : ""} aria-label={"Select step " + (index + 1)} onClick={() => { setSelected(index); changeDraft(entry.step); setCandidateId(""); }}>{index + 1}. {description(entry.step)}</button></li>)}</ol>
        {selectedStep && selected !== undefined ? <><div className="recorder-toolbar">
          <button disabled={busy || (pointMode && !canRepairPoint)} onClick={() => edit({ kind: "replace", index: selected, step: draft, frameRevision: frame?.revision })}>{pointMode ? "Save point repair" : "Replace step"}</button>
          <button disabled={busy || pointMode} onClick={() => edit({ kind: "insert", index: selected + 1, step: draft })}>Insert after</button>
          <button disabled={busy} onClick={() => { edit({ kind: "remove", index: selected }); setSelected(undefined); }}>Delete step</button>
          <button disabled={busy || selected === 0} onClick={() => { edit({ kind: "move", index: selected, to: selected - 1 }); setSelected(selected - 1); }}>Move up</button>
          <button disabled={busy || selected >= session.steps.length - 1} onClick={() => { edit({ kind: "move", index: selected, to: selected + 1 }); setSelected(selected + 1); }}>Move down</button></div>
          <div className="recorder-toolbar"><button disabled={busy} onClick={() => void work(async () => update(await api.replayRecording(session.id, session.sequenceRevision, selected)))}>Replay before step</button><button disabled={busy} onClick={() => void work(async () => update(await api.replayRecording(session.id, session.sequenceRevision, selected + 1)))}>Replay through step</button></div>
        </> : null}
      </section>
      {savePreview ? <section className="recorder-save"><h3>Review files before saving</h3><p>Review every scene prefix, shot, viewport, frame, composition, validation, output path, and pack membership below.</p>
        {savePreview.files.map(file => <details key={file.path} open><summary>{file.path}</summary><div className="recorder-file-pair"><div><strong>Current</strong><pre>{file.current ?? "(new file)"}</pre></div><div><strong>Proposed</strong><pre>{file.proposed}</pre></div></div></details>)}
        <label className="recorder-check"><input type="checkbox" checked={saveConfirmed} onChange={event => setSaveConfirmed(event.target.checked)} />I reviewed these exact files and authorize saving them.</label>
        {overwriteNeeded ? <label className="recorder-check"><input type="checkbox" checked={overwrite} onChange={event => setOverwrite(event.target.checked)} />I authorize replacing the displayed existing files.</label> : null}
        <button disabled={busy || !saveConfirmed || Boolean(overwriteNeeded && !overwrite)} onClick={() => void work(async () => { update(await api.saveRecording(session.id, savePreview, overwrite)); onSaved(); setNotice("Scene and pack saved. Stop recording, then run the saved shots to review real takes and approve baselines."); })}>Save reviewed files</button>
      </section> : null}
    </div>}
  </dialog>;
}
