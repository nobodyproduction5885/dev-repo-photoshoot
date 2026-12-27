import { ArtifactImage, ArtifactLink } from "./ArtifactImage";
import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronRight,
  Clock3,
  FileJson2,
  GitCompareArrows,
  Image as ImageIcon,
  Play,
  RefreshCw,
  ShieldCheck
} from "lucide-react";
import type { SerializedRunReport } from "../api";
import { ChangeMetric, StatusPill } from "./Status";

type RunFilter = "all" | "passed" | "changed" | "failed";

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatDuration(value: number): string {
  if (value < 1000) return `${value} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

export function RunHistory({
  runs,
  selectedRunId,
  baselineUrl,
  onSelect,
  onApprove,
  onRerun,
  approving,
  running
}: {
  runs: SerializedRunReport[];
  selectedRunId?: string;
  baselineUrl?: string;
  onSelect: (id: string) => void;
  onApprove: (run: SerializedRunReport) => void;
  onRerun: (run: SerializedRunReport) => void;
  approving?: boolean;
  running?: boolean;
}) {
  const [filter, setFilter] = useState<RunFilter>("all");
  const [slider, setSlider] = useState(50);
  const filtered = useMemo(
    () => filter === "all" ? runs : runs.filter((run) => run.status === filter),
    [filter, runs]
  );
  const selected = runs.find((run) => run.id === selectedRunId) ?? filtered[0];

  useEffect(() => {
    if (!selectedRunId && filtered[0]) onSelect(filtered[0].id);
  }, [filtered, onSelect, selectedRunId]);

  return (
    <section className="runs-view">
      <div className="runs-list-panel">
        <header className="view-header view-header--compact">
          <div>
            <span className="section-kicker">Takes</span>
            <h2>Capture history</h2>
          </div>
          <span className="record-count">{filtered.length}</span>
        </header>
        <div className="filter-tabs">
          {(["all", "passed", "changed", "failed"] as RunFilter[]).map((value) => (
            <button
              type="button"
              key={value}
              className={filter === value ? "is-active" : ""}
              onClick={() => setFilter(value)}
            >
              {value[0].toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
        <div className="run-list">
          {filtered.map((run) => (
            <button
              type="button"
              className={selected?.id === run.id ? "run-row is-selected" : "run-row"}
              key={run.id}
              onClick={() => onSelect(run.id)}
            >
              <span className={`run-thumb run-thumb--${run.status}`}>
                {run.artifactUrls.final ? <ArtifactImage src={run.artifactUrls.final} alt="" /> : <ImageIcon size={18} />}
              </span>
              <span className="run-row__body">
                <strong>{run.shotName}</strong>
                <small>{formatDate(run.startedAt)} · {formatDuration(run.durationMs)}</small>
              </span>
              <span className="run-row__metric">
                <StatusPill status={run.status} label="" />
                <ChangeMetric ratio={run.comparison.changedRatio} />
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
          {!filtered.length ? (
            <div className="list-empty">
              <Clock3 size={22} />
              <strong>No matching takes</strong>
              <p>Run a shot from Studio to create the first record.</p>
            </div>
          ) : null}
        </div>
      </div>

      <div className="run-detail">
        {selected ? (
          <>
            <header className="run-detail__header">
              <div>
                <span className="section-kicker">{selected.projectId} / {selected.shotId}</span>
                <h2>{selected.shotName}</h2>
                <p>{formatDate(selected.startedAt)} · {formatDuration(selected.durationMs)}</p>
              </div>
              <div className="run-actions">
                <button type="button" className="secondary-button" onClick={() => onRerun(selected)} disabled={running}>
                  <RefreshCw size={15} />
                  {running ? "Running…" : "Run again"}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => onApprove(selected)}
                  disabled={approving || selected.status === "failed"}
                >
                  <ShieldCheck size={15} />
                  {approving ? "Approving…" : "Approve take"}
                </button>
              </div>
            </header>

            <div className="compare-panel">
              <div className="compare-toolbar">
                <span><GitCompareArrows size={15} /> Approved vs current</span>
                <label>
                  Split
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={slider}
                    onChange={(event) => setSlider(Number(event.target.value))}
                  />
                </label>
              </div>
              <div
                className="compare-stage"
                style={{
                  aspectRatio: `${selected.viewport.width} / ${selected.viewport.height}`
                }}
              >
                {selected.artifactUrls.final ? (
                  <ArtifactImage src={selected.artifactUrls.final} alt="Current take" className="compare-current" />
                ) : null}
                {baselineUrl ? (
                  <ArtifactImage
                    className="compare-baseline"
                    src={baselineUrl}
                    alt="Approved baseline"
                    style={{ clipPath: `inset(0 ${100 - slider}% 0 0)` }}
                  />
                ) : (
                  <div className="compare-no-baseline">
                    <ShieldCheck size={20} />
                    No approved baseline
                  </div>
                )}
                <span className="compare-divider" style={{ left: `${slider}%` }} />
                <span className="compare-label compare-label--left">Approved</span>
                <span className="compare-label compare-label--right">Current</span>
              </div>
            </div>

            <div className="run-facts">
              <div>
                <span>Status</span>
                <StatusPill status={selected.status} />
              </div>
              <div>
                <span>Changed pixels</span>
                <strong>{selected.comparison.changedPixels.toLocaleString()}</strong>
              </div>
              <div>
                <span>Difference</span>
                <ChangeMetric ratio={selected.comparison.changedRatio} />
              </div>
              <div>
                <span>Threshold</span>
                <strong>{(selected.comparison.threshold * 100).toFixed(2)}%</strong>
              </div>
              <div>
                <span>Commit</span>
                <code>{selected.commit?.slice(0, 9) ?? "working tree"}</code>
              </div>
            </div>

            <div className="run-validation">
              <header>
                <span><Check size={15} /> Validation checks</span>
                <em>{selected.validation.checks.filter((check) => check.passed).length}/{selected.validation.checks.length}</em>
              </header>
              <div>
                {selected.validation.checks.map((check, index) => (
                  <div className={check.passed ? "validation-row is-passed" : "validation-row is-failed"} key={`${check.kind}-${index}`}>
                    <span>{check.passed ? <Check size={13} /> : "!"}</span>
                    <div>
                      <strong>{check.label}</strong>
                      {check.detail ? <small>{check.detail}</small> : null}
                    </div>
                  </div>
                ))}
                {!selected.validation.checks.length ? (
                  <p className="muted-copy">No explicit checks were configured for this shot.</p>
                ) : null}
              </div>
            </div>

            <div className="artifact-strip">
              <ArtifactLink source={selected.artifactUrls.raw} name="raw.png"><ImageIcon size={14} /> Raw</ArtifactLink>
              <ArtifactLink source={selected.artifactUrls.framed} name="framed.png"><ImageIcon size={14} /> Framed</ArtifactLink>
              <ArtifactLink source={selected.artifactUrls.final} name="final.png"><ImageIcon size={14} /> Final</ArtifactLink>
              {selected.artifactUrls.diff ? <ArtifactLink source={selected.artifactUrls.diff} name="diff.png"><GitCompareArrows size={14} /> Diff</ArtifactLink> : null}
              <ArtifactLink source={selected.artifactUrls.report} name="report.json"><FileJson2 size={14} /> Report</ArtifactLink>
            </div>
          </>
        ) : (
          <div className="detail-empty">
            <Play size={28} />
            <h2>No take selected</h2>
            <p>Capture a shot, then inspect its artifacts, validation, and baseline difference here.</p>
          </div>
        )}
      </div>
    </section>
  );
}
