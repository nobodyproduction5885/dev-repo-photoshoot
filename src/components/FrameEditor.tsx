import { ArtifactImage } from "./ArtifactImage";
import { useEffect, useMemo, useRef, useState } from "react";
import { Aperture, ImageOff, Move, Scan } from "lucide-react";
import type { NormalizedRect, ShotManifest } from "../shared/types";

type DragMode = "move" | "nw" | "ne" | "sw" | "se";

interface DragState {
  mode: DragMode;
  x: number;
  y: number;
  rect: NormalizedRect;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function frameRect(shot: ShotManifest): NormalizedRect {
  if (shot.frame.kind === "normalized") return shot.frame.rect;
  if (shot.frame.kind === "anchor" && shot.frame.fallback) return shot.frame.fallback;
  return { x: 0, y: 0, width: 1, height: 1 };
}

export type StageAsset = "final" | "raw" | "framed" | "diff" | "baseline";

export function FrameEditor({
  shot,
  imageUrl,
  asset,
  onAssetChange,
  onFrameChange,
  running
}: {
  shot: ShotManifest;
  imageUrl?: string;
  asset: StageAsset;
  onAssetChange: (asset: StageAsset) => void;
  onFrameChange: (rect: NormalizedRect) => void;
  running?: boolean;
}) {
  const [rect, setRect] = useState<NormalizedRect>(() => frameRect(shot));
  const drag = useRef<DragState | null>(null);
  const latestRect = useRef<NormalizedRect>(frameRect(shot));
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const next = frameRect(shot);
    latestRect.current = next;
    setRect(next);
  }, [shot]);

  const ratio = useMemo(() => {
    if (asset === "final" || asset === "diff" || asset === "baseline") {
      return `${shot.composition.width} / ${shot.composition.height}`;
    }
    if (asset === "framed") {
      const current = frameRect(shot);
      return `${Math.max(1, shot.viewport.width * current.width)} / ${Math.max(1, shot.viewport.height * current.height)}`;
    }
    return `${shot.viewport.width} / ${shot.viewport.height}`;
  }, [asset, shot]);

  const begin = (mode: DragMode, event: React.PointerEvent): void => {
    if (asset !== "raw") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      mode,
      x: event.clientX,
      y: event.clientY,
      rect: { ...rect }
    };
  };

  const move = (event: React.PointerEvent): void => {
    const current = drag.current;
    const bounds = stage.current?.getBoundingClientRect();
    if (!current || !bounds) return;
    const dx = (event.clientX - current.x) / bounds.width;
    const dy = (event.clientY - current.y) / bounds.height;
    const minimum = 0.04;
    let next = { ...current.rect };

    if (current.mode === "move") {
      next.x = clamp(current.rect.x + dx, 0, 1 - current.rect.width);
      next.y = clamp(current.rect.y + dy, 0, 1 - current.rect.height);
    } else {
      if (current.mode.includes("w")) {
        const right = current.rect.x + current.rect.width;
        next.x = clamp(current.rect.x + dx, 0, right - minimum);
        next.width = right - next.x;
      }
      if (current.mode.includes("e")) {
        next.width = clamp(current.rect.width + dx, minimum, 1 - current.rect.x);
      }
      if (current.mode.includes("n")) {
        const bottom = current.rect.y + current.rect.height;
        next.y = clamp(current.rect.y + dy, 0, bottom - minimum);
        next.height = bottom - next.y;
      }
      if (current.mode.includes("s")) {
        next.height = clamp(current.rect.height + dy, minimum, 1 - current.rect.y);
      }
    }
    latestRect.current = next;
    setRect(next);
  };

  const end = (): void => {
    if (!drag.current) return;
    drag.current = null;
    onFrameChange(latestRect.current);
  };

  return (
    <section className="stage-shell">
      <div className="stage-toolbar">
        <div className="segmented" aria-label="Preview asset">
          {(["final", "raw", "framed", "diff", "baseline"] as StageAsset[]).map((value) => (
            <button
              type="button"
              key={value}
              className={asset === value ? "is-active" : ""}
              onClick={() => onAssetChange(value)}
            >
              {value === "final" ? "Composed" : value[0].toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
        <div className="stage-toolbar__meta">
          {asset === "raw" ? (
            <>
              <Move size={13} />
              Drag the frame or its corners
            </>
          ) : (
            <>
              <Scan size={13} />
              {shot.composition.width} × {shot.composition.height}
            </>
          )}
        </div>
      </div>

      <div className="stage-workbench">
        <div className={`stage-mat${running ? " is-capturing" : ""}`}>
          <div
            ref={stage}
            className="stage"
            style={{ aspectRatio: ratio }}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          >
            {imageUrl ? (
              <ArtifactImage src={imageUrl} alt={`${shot.name} ${asset} preview`} draggable={false} />
            ) : (
              <div className="stage-empty">
                <span><Aperture size={28} /></span>
                <strong>No take for this shot</strong>
                <p>Run the recipe to stage the application and capture its first deterministic image.</p>
              </div>
            )}

            {imageUrl && asset === "raw" ? (
              <>
                <div
                  className="frame-overlay"
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.width * 100}%`,
                    height: `${rect.height * 100}%`
                  }}
                  onPointerDown={(event) => begin("move", event)}
                >
                  <span className="frame-overlay__label">
                    {shot.frame.kind === "anchor" ? "Anchor fallback" : "Camera frame"}
                  </span>
                  <span className="frame-overlay__crosshair" />
                  {(["nw", "ne", "sw", "se"] as DragMode[]).map((corner) => (
                    <button
                      key={corner}
                      type="button"
                      aria-label={`Resize ${corner}`}
                      className={`frame-handle frame-handle--${corner}`}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        begin(corner, event);
                      }}
                    />
                  ))}
                </div>
                <div className="stage-ruler stage-ruler--top">
                  {shot.viewport.width}px
                </div>
                <div className="stage-ruler stage-ruler--side">
                  {shot.viewport.height}px
                </div>
              </>
            ) : null}

            {running ? (
              <div className="capture-overlay">
                <span className="capture-scanline" />
                <div>
                  <Aperture size={22} />
                  <strong>Staging take</strong>
                  <small>Starting target, replaying scene, waiting for stability</small>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <footer className="stage-footer">
        <span><ImageOff size={13} /> Raw captures stay outside committed assets</span>
        <span>Viewport {shot.viewport.width} × {shot.viewport.height} · DPR {shot.viewport.deviceScaleFactor ?? 1}</span>
      </footer>
    </section>
  );
}
