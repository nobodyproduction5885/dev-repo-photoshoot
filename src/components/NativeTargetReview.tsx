import { useEffect, useState } from "react";
import { Monitor, RefreshCw, Search, ShieldCheck, Unplug } from "lucide-react";
import { api, type NativeActionPreview, type NativeUiaInspection, type NativeUiaNode, type NativeWindowCandidate } from "../api";

interface NativeTargetReviewProps {
  projectId: string;
  reviewed: boolean;
  onReviewChange(reviewed: boolean): void;
  onNotice(kind: "success" | "error", title: string, detail?: string): void;
}

function bounds(candidate: NativeWindowCandidate): string {
  const [left, top, right, bottom] = candidate.bounds;
  return `${right - left}×${bottom - top} at ${left},${top}`;
}

function stateLabel(candidate: NativeWindowCandidate): string {
  if (candidate.refusal !== "OK") return candidate.refusal.replaceAll("_", " ").toLowerCase();
  if (candidate.minimized) return "minimized";
  if (candidate.cloaked) return "cloaked";
  return "available";
}

function canInvokeReviewedWin32Button(node: NativeUiaNode): boolean {
  return Boolean(
    node.automationId &&
    node.patterns.invoke &&
    !node.password &&
    node.enabled &&
    !node.offscreen &&
    node.controlType === 50000 &&
    node.controlTypeName === "button" &&
    node.className === "Button" &&
    node.frameworkId === "Win32"
  );
}

export function NativeTargetReview({ projectId, reviewed: reviewReady, onReviewChange, onNotice }: NativeTargetReviewProps) {
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<NativeWindowCandidate[]>([]);
  const [discoveryId, setDiscoveryId] = useState<string>();
  const [resolution, setResolution] = useState<"unique" | "ambiguous" | "missing">();
  const [reviewedHwnd, setReviewedHwnd] = useState<string>();
  const [expiresAt, setExpiresAt] = useState<number>();
  const [inspection, setInspection] = useState<NativeUiaInspection>();
  const [actionPreview, setActionPreview] = useState<NativeActionPreview>();

  useEffect(() => {
    setCandidates([]);
    setDiscoveryId(undefined);
    setResolution(undefined);
    setReviewedHwnd(undefined);
    setExpiresAt(undefined);
    setInspection(undefined);
    setActionPreview(undefined);
    onReviewChange(false);
    return () => { void api.nativeRelease(projectId).catch(() => undefined); };
  }, [projectId]);

  useEffect(() => {
    if (!expiresAt) return;
    const delay = Math.max(0, expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      setReviewedHwnd(undefined);
      setExpiresAt(undefined);
      setInspection(undefined);
      setActionPreview(undefined);
      setCandidates([]);
      setDiscoveryId(undefined);
      setResolution(undefined);
      onReviewChange(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [expiresAt, onReviewChange]);

  useEffect(() => {
    if (reviewReady || !reviewedHwnd) return;
    setReviewedHwnd(undefined);
    setExpiresAt(undefined);
    setInspection(undefined);
    setActionPreview(undefined);
    setCandidates([]);
    setDiscoveryId(undefined);
    setResolution(undefined);
  }, [reviewReady, reviewedHwnd]);

  const discover = async () => {
    setBusy(true);
    try {
      const support = await api.nativeSupport();
      if (!support.supported) throw new Error("Native Windows capture is not supported on this host.");
      const found = await api.nativeDiscover(projectId);
      setCandidates(found.windows);
      setDiscoveryId(found.discoveryId);
      setResolution(found.resolution);
      setReviewedHwnd(undefined);
      setExpiresAt(undefined);
      setInspection(undefined);
      setActionPreview(undefined);
      onReviewChange(false);
      if (found.resolution === "missing") onNotice("error", "No matching native window", "Open the target application, then scan again.");
    } catch (error) {
      onNotice("error", "Native window discovery failed", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const review = async (candidate: NativeWindowCandidate) => {
    if (!discoveryId || candidate.refusal !== "OK") return;
    setBusy(true);
    try {
      const result = await api.nativeReview(projectId, discoveryId, candidate.hwnd);
      setReviewedHwnd(candidate.hwnd);
      setExpiresAt(result.expiresAt);
      setInspection(undefined);
      setActionPreview(undefined);
      onReviewChange(true);
      onNotice("success", "Native window reviewed", candidate.title || `${candidate.executable} · ${candidate.windowClass}`);
    } catch (error) {
      setReviewedHwnd(undefined);
      setExpiresAt(undefined);
      setInspection(undefined);
      setActionPreview(undefined);
      onReviewChange(false);
      onNotice("error", "Window review failed", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const inspectControls = async () => {
    if (!reviewedHwnd) return;
    setBusy(true);
    try {
      const result = await api.nativeInspect(projectId);
      setInspection(result);
      setActionPreview(undefined);
      onNotice(
        "success",
        "Native controls inspected",
        `${result.nodes.length} bounded control-view element${result.nodes.length === 1 ? "" : "s"}${result.truncated ? " · truncated" : ""}`
      );
    } catch (error) {
      setInspection(undefined);
      setActionPreview(undefined);
      onNotice("error", "Native control inspection failed", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const previewInvoke = async (node: NativeUiaNode) => {
    if (!inspection || !canInvokeReviewedWin32Button(node)) return;
    setBusy(true);
    try {
      const result = await api.nativePreviewAction(projectId, inspection.inspectionId, node.id);
      setActionPreview(result);
      onNotice("success", "Native action ready for review", `Reviewed Win32 button · ${result.target.name || result.target.automationId}`);
    } catch (error) {
      setActionPreview(undefined);
      onNotice("error", "Native action review failed", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const executeInvoke = async () => {
    if (!actionPreview) return;
    setBusy(true);
    try {
      await api.nativeExecuteAction(projectId, actionPreview.actionReviewId);
      setInspection(undefined);
      setActionPreview(undefined);
      onNotice("success", "Reviewed native action executed", "Win32 button action completed. Inspect again before executing another action.");
    } catch (error) {
      setInspection(undefined);
      setActionPreview(undefined);
      onNotice("error", "Native action failed", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const release = async () => {
    setBusy(true);
    try {
      await api.nativeRelease(projectId);
      setReviewedHwnd(undefined);
      setExpiresAt(undefined);
      setInspection(undefined);
      setActionPreview(undefined);
      setCandidates([]);
      setDiscoveryId(undefined);
      setResolution(undefined);
      onReviewChange(false);
      onNotice("success", "Native review released");
    } catch (error) {
      onNotice("error", "Native review could not be released", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const reviewedCandidate = candidates.find((candidate) => candidate.hwnd === reviewedHwnd);

  return (
    <section className="native-review" aria-label="Native window review">
      <header>
        <span className="native-review__icon"><Monitor size={16} /></span>
        <div>
          <strong>{reviewedCandidate ? "Native window ready" : "Review a native window before capture"}</strong>
          <small>
            {reviewedCandidate
              ? "The reviewed HWND is held only for this short local session. Run shot uses the existing WGC capture pipeline."
              : "Repo Photoshoot will discover only selector-matching windows. Nothing is selected automatically."}
          </small>
        </div>
        <div className="native-review__actions">
          <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => void discover()}>
            <RefreshCw size={13} className={busy ? "spin" : undefined} />
            {candidates.length ? "Scan again" : "Find windows"}
          </button>
          {reviewedCandidate ? (
            <>
              <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => void inspectControls()}>
                <Search size={13} />
                Inspect controls
              </button>
              <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => void release()}>
                <Unplug size={13} />
                Release
              </button>
            </>
          ) : null}
        </div>
      </header>

      {reviewedCandidate ? (
        <>
          <div className="native-reviewed">
            <ShieldCheck size={15} />
            <span>
              <strong>{reviewedCandidate.title || reviewedCandidate.executable}</strong>
              <small>{reviewedCandidate.executable} · {reviewedCandidate.windowClass} · {bounds(reviewedCandidate)}</small>
            </span>
            <em>reviewed</em>
          </div>
          {inspection ? (
            <div className="native-uia">
              <div className="native-uia__summary">
                <span>{inspection.nodes.length} semantic element{inspection.nodes.length === 1 ? "" : "s"}</span>
                <small>{inspection.truncated ? "Bound reached; results truncated." : "Inspection only — no action was executed."}</small>
              </div>
              <div className="native-uia__list">
                {inspection.nodes.map((node) => (
                  <div className="native-uia__node" key={node.id} style={{ paddingLeft: `${10 + node.depth * 14}px` }}>
                    <span>
                      <strong>{node.name || node.automationId || node.controlTypeName}</strong>
                      <small>
                        {node.controlTypeName}
                        {node.automationId ? ` · #${node.automationId}` : ""}
                        {node.className ? ` · ${node.className}` : ""}
                        {node.password ? " · sensitive text redacted" : ""}
                      </small>
                    </span>
                    <div className="native-uia__node-actions">
                      <code>
                        {node.patterns.invoke ? "invoke " : ""}
                        {node.patterns.value ? "value " : ""}
                        {node.patterns.selectionItem ? "select " : ""}
                        {node.patterns.toggle ? "toggle " : ""}
                        {node.patterns.expandCollapse ? "expand " : ""}
                      </code>
                      {canInvokeReviewedWin32Button(node) ? (
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          disabled={busy}
                          onClick={() => void previewInvoke(node)}
                        >
                          Review Win32 button
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
              {actionPreview ? (
                <div className="native-action-review">
                  <span>
                    <strong>Win32 button · {actionPreview.target.name || actionPreview.target.automationId}</strong>
                    <small>
                      #{actionPreview.target.automationId} · {actionPreview.target.controlTypeName}
                      {actionPreview.target.className ? ` · ${actionPreview.target.className}` : ""}
                    </small>
                    <small>{actionPreview.transport} · UIA identity is revalidated before the bounded Win32 button command notification is sent.</small>
                    <small>This executes only after this second explicit confirmation. The proposal expires with the reviewed native session.</small>
                  </span>
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    disabled={busy}
                    onClick={() => void executeInvoke()}
                  >
                    Execute reviewed button
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : candidates.length ? (
        <div className="native-candidates">
          <div className="native-candidates__summary">
            <span>{candidates.length} match{candidates.length === 1 ? "" : "es"}</span>
            <small>{resolution === "ambiguous" ? "Choose the exact window you intend to capture." : "Review the match before authorizing capture."}</small>
          </div>
          {candidates.map((candidate) => {
            const allowed = candidate.refusal === "OK";
            return (
              <div className={`native-candidate ${allowed ? "" : "is-refused"}`} key={candidate.hwnd}>
                <span className="native-candidate__body">
                  <strong>{candidate.title || "(untitled window)"}</strong>
                  <small>{candidate.executable} · {candidate.windowClass}</small>
                  <small>{bounds(candidate)} · {stateLabel(candidate)}</small>
                </span>
                <button
                  type="button"
                  className="secondary-button compact-button"
                  disabled={busy || !allowed}
                  title={allowed ? "Review and select this window" : `Capture refused: ${candidate.refusal}`}
                  onClick={() => void review(candidate)}
                >
                  <ShieldCheck size={13} />
                  Review & select
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="native-review__empty">Open the target application, then choose <strong>Find windows</strong>. Capture remains disabled until you explicitly review one match.</p>
      )}
    </section>
  );
}
