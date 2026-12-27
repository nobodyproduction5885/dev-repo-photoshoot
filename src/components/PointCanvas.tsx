import { useRef } from "react";
import { ArtifactImage } from "./ArtifactImage";
import { normalizePointCoordinate } from "../shared/point-actions";
import type { Viewport } from "../shared/types";

export interface CanvasPoint { x: number; y: number; label?: string; index: number }
export function PointCanvas({ image, alt, viewport, points = [], selected, placing, onPlace, onMove, onSelect }: {
  image?: string; alt: string; viewport: Viewport; points?: CanvasPoint[]; selected?: number; placing?: boolean;
  onPlace?: (point: { x: number; y: number }) => void;
  onMove?: (index: number, point: { x: number; y: number }) => void;
  onSelect?: (index: number) => void;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | undefined>(undefined);
  const position = (event: React.PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: normalizePointCoordinate((event.clientX - rect.left) / Math.max(1, rect.width)), y: normalizePointCoordinate((event.clientY - rect.top) / Math.max(1, rect.height)) };
  };
  return <div ref={canvas} className={"point-studio__canvas" + (placing ? " is-adding" : "")}
    style={{ aspectRatio: viewport.width + " / " + viewport.height }}
    onPointerDown={event => { if (event.button === 0 && placing && image) { event.preventDefault(); onPlace?.(position(event)); } }}
    onPointerMove={event => { if (dragging.current !== undefined) onMove?.(dragging.current, position(event)); }}
    onPointerUp={() => { dragging.current = undefined; }} onPointerCancel={() => { dragging.current = undefined; }}>
    {image ? image.startsWith("data:image/png;base64,") ? <img src={image} alt={alt} draggable={false} /> : <ArtifactImage src={image} alt={alt} draggable={false} />
      : <div className="point-studio__no-capture"><strong>No raw capture yet</strong><span>Run the shot once, then place interaction points.</span></div>}
    {image ? points.map(point => <button key={point.index} type="button" className={"point-studio__marker" + (point.index === selected ? " is-selected" : "")}
      style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }}
      title={point.label} aria-label={(point.label || "Point " + (point.index + 1)) + " at " + point.x + ", " + point.y}
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); dragging.current = point.index; onSelect?.(point.index); }}
      onClick={event => { event.stopPropagation(); onSelect?.(point.index); }}><span>{point.index + 1}</span></button>) : null}
  </div>;
}
