import { useEffect, useRef, useState } from "react";
import type { LoadedProject, PackManifest, ProjectSummary, ShotManifest } from "../shared/types";
import type { CaptureSet, PresentationProfile } from "../shared/assets";
import { resolvePresentation } from "../shared/presentation-profiles";
import { ArtifactImage, ArtifactLink } from "./ArtifactImage";

interface AuthoringReview { reviewId: string; fingerprint: string; files: { path: string; current: string | null; proposed: string }[]; }
interface PromotionReview { setId: string; fingerprint: string; candidates: { runId: string; shotId: string; destination: string; finalSha256: string; width: number; height: number }[]; }
async function operation<T>(name: string, input: unknown = {}): Promise<T> {
  const token = localStorage.getItem("photoshoot.apiToken")?.trim();
  const response = await fetch("/api/platform/invoke/" + name, { method: "POST", redirect: "error", cache: "no-store", credentials: "same-origin", headers: { "content-type": "application/json", ...(token ? { "x-photoshoot-token": token } : {}) }, body: JSON.stringify(input) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? "Visual asset operation failed.");
  return value as T;
}
export default function AssetsWorkspace({ onClose }: { onClose: () => void }) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]), [projectId, setProjectId] = useState("");
  const [project, setProject] = useState<LoadedProject>(), [profiles, setProfiles] = useState<PresentationProfile[]>([]);
  const [packId, setPackId] = useState(""), [pack, setPack] = useState<PackManifest>();
  const [edits, setEdits] = useState<ShotManifest[]>([]), [selected, setSelected] = useState("");
  const [profileId, setProfileId] = useState("docs-standard@1"), [review, setReview] = useState<AuthoringReview>();
  const [captureSet, setCaptureSet] = useState<CaptureSet>(), [promotion, setPromotion] = useState<PromotionReview>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const inFlight = useRef(false);
  async function act(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  useEffect(() => {
    let cancelled = false;
    void Promise.all([operation<ProjectSummary[]>("projects.list"), operation<PresentationProfile[]>("profiles.list")]).then(([p, f]) => {
      if (!cancelled) { setProjects(p); setProfiles(f); setProjectId(p[0]?.id ?? ""); }
    }).catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false; setProject(undefined); setReview(undefined); setPromotion(undefined); setCaptureSet(undefined);
    if (projectId) void operation<LoadedProject>("projects.get", { projectId }).then(p => {
      if (!cancelled) { setProject(p); setPackId(p.packs[0]?.id ?? ""); }
    }).catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [projectId]);
  useEffect(() => {
    const p = project?.packs.find(candidate => candidate.id === packId);
    setPack(p ? structuredClone(p) : undefined);
    const shots = p ? p.shotIds.map(id => project!.shots.find(s => s.id === id)!).filter(Boolean) : [];
    setEdits(structuredClone(shots)); setSelected(shots[0]?.id ?? ""); setReview(undefined); setPromotion(undefined); setCaptureSet(undefined);
  }, [project, packId]);
  const shot = edits.find(s => s.id === selected);
  function invalidateDraftReview() { setReview(undefined); setPromotion(undefined); }
  function changeShot(change: Partial<ShotManifest>) {
    setEdits(previous => previous.map(s => s.id === selected ? { ...s, ...change } : s)); invalidateDraftReview();
  }
  function move(index: number, delta: number) {
    if (!pack) return;
    const ids = [...pack.shotIds], next = index + delta;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    setPack({ ...pack, shotIds: ids }); invalidateDraftReview();
  }
  return <section className="photoshoot-assets-panel">
    <header><div><h1>Repository visual assets</h1><p>Recipes → candidate capture set → review → explicit approval</p></div><button disabled={busy} onClick={onClose}>Close</button></header>
    <p className="asset-warning">Development implementation — final qualification is pending. Refresh and verify never approve repository images.</p>
    {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    <fieldset disabled={busy}>
      <label>Repository <select value={projectId} onChange={e => setProjectId(e.target.value)}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Pack <select value={packId} onChange={e => setPackId(e.target.value)}>{project?.packs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    </fieldset>
    {pack ? <div className="asset-columns">
      <fieldset disabled={busy}>
        <legend>1. Edit presentation and pack</legend>
        <label>Pack name<input value={pack.name} onChange={e => { setPack({ ...pack, name: e.target.value }); invalidateDraftReview(); }} /></label>
        <label>Versioned defaults<select value={profileId} onChange={e => setProfileId(e.target.value)}>{profiles.map(p => <option value={p.id} key={p.id}>{p.label} · {p.id}</option>)}</select></label>
        <button onClick={() => { try { setEdits(edits.map(s => resolvePresentation(s, profileId))); invalidateDraftReview(); } catch (e) { setError(String(e)); } }}>Apply defaults to draft only</button>
        <ol>{pack.shotIds.map((id, i) => <li key={id}>
          <button aria-pressed={selected === id} onClick={() => setSelected(id)}>{edits.find(s => s.id === id)?.name ?? id}</button>
          <button aria-label={`Move ${id} earlier`} onClick={() => move(i, -1)}>↑</button><button aria-label={`Move ${id} later`} onClick={() => move(i, 1)}>↓</button>
          <button disabled={pack.shotIds.length <= 1} onClick={() => { const remaining = pack.shotIds.filter(s => s !== id); setPack({ ...pack, shotIds: remaining }); if (selected === id) setSelected(remaining[0] ?? ""); invalidateDraftReview(); }}>Remove from pack</button>
        </li>)}</ol>
        <label>Add existing authored shot<select value="" onChange={e => {
          const add = project!.shots.find(s => s.id === e.target.value); if (!add) return;
          setPack({ ...pack, shotIds: [...pack.shotIds, add.id] }); if (!edits.some(s => s.id === add.id)) setEdits([...edits, structuredClone(add)]); setSelected(add.id); invalidateDraftReview();
        }}><option value="">Choose a shot</option>{project?.shots.filter(s => !pack.shotIds.includes(s.id)).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {shot ? <>
          <label>Shot name<input value={shot.name} onChange={e => changeShot({ name: e.target.value })} /></label>
          <label>Output filename<input value={shot.output.filename} onChange={e => changeShot({ output: { ...shot.output, filename: e.target.value } })} /></label>
          <label>Approved directory<input value={shot.output.approvedDirectory} onChange={e => changeShot({ output: { ...shot.output, approvedDirectory: e.target.value } })} /></label>
          <div className="asset-numbers">{(["width", "height", "padding", "radius"] as const).map(key => <label key={key}>Canvas {key}<input type="number" min="0" value={shot.composition[key]} onChange={e => changeShot({ composition: { ...shot.composition, [key]: Number(e.target.value) } })} /></label>)}</div>
          <div className="asset-numbers">{(["width", "height"] as const).map(key => <label key={key}>Viewport {key}<input type="number" min="1" value={shot.viewport[key]} onChange={e => changeShot({ viewport: { ...shot.viewport, [key]: Number(e.target.value) } })} /></label>)}</div>
          <label>Background<input value={shot.composition.background} onChange={e => changeShot({ composition: { ...shot.composition, background: e.target.value } })} /></label>
          <label>Title<input value={shot.composition.title ?? ""} onChange={e => changeShot({ composition: { ...shot.composition, title: e.target.value } })} /></label>
          <label>Subtitle<input value={shot.composition.subtitle ?? ""} onChange={e => changeShot({ composition: { ...shot.composition, subtitle: e.target.value } })} /></label>
          <label><input type="checkbox" checked={shot.composition.shadow} onChange={e => changeShot({ composition: { ...shot.composition, shadow: e.target.checked } })} /> Shadow</label>
          <label><input type="checkbox" checked={shot.composition.browserFrame ?? false} onChange={e => changeShot({ composition: { ...shot.composition, browserFrame: e.target.checked } })} /> Browser frame</label>
          <details><summary>Resolved shot, framing and validation</summary><pre>{JSON.stringify(shot, null, 2)}</pre><p>Framing and validation remain ordinary shot properties editable in the existing Shot Inspector or the authoring.preview API.</p></details>
        </> : null}
        <button onClick={() => void act(async () => { setReview(await operation("authoring.preview", { projectId, edits: edits.filter(s => pack.shotIds.includes(s.id)), pack })); })}>Preview recipe changes</button>
        {review ? <div><h3>Review exact proposed files</h3>{review.files.map(file => <details key={file.path}><summary>{file.path}</summary><h4>Current</h4><pre>{file.current ?? "New file"}</pre><h4>Proposed</h4><pre>{file.proposed}</pre></details>)}
          <button onClick={() => void act(async () => { await operation("authoring.apply", { reviewId: review.reviewId, fingerprint: review.fingerprint, confirmed: true }); setReview(undefined); setProject(await operation("projects.get", { projectId })); setNotice("Reviewed recipe files saved. No image baseline was approved."); })}>Confirm these recipe changes</button></div> : null}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>2. Capture, compare and approve separately</legend>
        <p>These operations use the saved recipe, not unsaved draft edits.</p>
        <button onClick={() => void act(async () => { setPromotion(undefined); setCaptureSet(await operation("assets.refresh", { projectId, packId })); })}>Refresh candidate set</button>
        <button onClick={() => void act(async () => { setPromotion(undefined); setCaptureSet(await operation("assets.verify", { projectId, packId })); })}>Verify without approval</button>
        <button onClick={() => void act(async () => setNotice(JSON.stringify(await operation("assets.freshness", { projectId, packId }), null, 2)))}>Check recipe/image freshness</button>
        {captureSet ? <><h3>Capture set {captureSet.status}</h3><code>{captureSet.id}</code><p>{captureSet.error}</p><ol>{captureSet.runIds.map(id => <li key={id}><ArtifactLink source={`/api/artifacts/runs/${encodeURIComponent(id)}/final`} name={`${id}.png`}>{id}</ArtifactLink></li>)}</ol>
          <button disabled={captureSet.status === "failed" || captureSet.status === "running"} onClick={() => void act(async () => setPromotion(await operation("assets.review", { setId: captureSet.id })))}>Review candidate images and destinations</button></> : null}
        {promotion ? <><h3>3. Explicit baseline approval</h3><p>This changes approved repository image files. Changed recipes, images or baselines invalidate this review.</p>{promotion.candidates.map(c => <article key={c.runId}><p>{c.shotId} → {c.destination} · {c.width} × {c.height}</p><ArtifactImage loading="lazy" alt={`Candidate ${c.shotId}`} src={`/api/artifacts/runs/${encodeURIComponent(c.runId)}/final`} /><code>{c.finalSha256}</code></article>)}
          <button onClick={() => void act(async () => { await operation("assets.promote", { setId: promotion.setId, fingerprint: promotion.fingerprint, approvalConfirmed: true }); setPromotion(undefined); setNotice("The explicitly reviewed capture set was approved."); })}>Approve these exact images and destinations</button></> : null}
      </fieldset>
    </div> : <p>Register a repository and create a shot pack in Studio to begin.</p>}
  </section>;
}
