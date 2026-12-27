import type { FrameSpec, NormalizedRect, Viewport } from "./types.js";

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function normalizedToPixels(rect: NormalizedRect, viewport: Viewport): PixelRect {
  const x = Math.round(rect.x * viewport.width);
  const y = Math.round(rect.y * viewport.height);
  const width = Math.round(rect.width * viewport.width);
  const height = Math.round(rect.height * viewport.height);
  return clampPixelRect({ x, y, width, height }, viewport);
}

export function clampPixelRect(rect: PixelRect, viewport: Viewport): PixelRect {
  const x = Math.max(0, Math.min(Math.round(rect.x), viewport.width - 1));
  const y = Math.max(0, Math.min(Math.round(rect.y), viewport.height - 1));
  const width = Math.max(1, Math.min(Math.round(rect.width), viewport.width - x));
  const height = Math.max(1, Math.min(Math.round(rect.height), viewport.height - y));
  return { x, y, width, height };
}

export function parseAspectRatio(value?: string): number | undefined {
  if (!value) return undefined;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  return width / height;
}

export function fitAspectRatio(rect: PixelRect, aspectRatio: string | undefined, viewport: Viewport): PixelRect {
  const ratio = parseAspectRatio(aspectRatio);
  if (!ratio) return clampPixelRect(rect, viewport);

  const current = rect.width / rect.height;
  let width = rect.width;
  let height = rect.height;
  let x = rect.x;
  let y = rect.y;

  if (current > ratio) {
    height = width / ratio;
    y -= (height - rect.height) / 2;
  } else {
    width = height * ratio;
    x -= (width - rect.width) / 2;
  }

  if (width > viewport.width) {
    width = viewport.width;
    height = width / ratio;
  }
  if (height > viewport.height) {
    height = viewport.height;
    width = height * ratio;
  }

  x = Math.max(0, Math.min(x, viewport.width - width));
  y = Math.max(0, Math.min(y, viewport.height - height));
  return clampPixelRect({ x, y, width, height }, viewport);
}

export function fallbackFrame(frame: FrameSpec, viewport: Viewport): PixelRect {
  if (frame.kind === "viewport") {
    return { x: 0, y: 0, width: viewport.width, height: viewport.height };
  }
  const normalized = frame.kind === "normalized" ? frame.rect : frame.fallback;
  const base = normalized
    ? normalizedToPixels(normalized, viewport)
    : { x: 0, y: 0, width: viewport.width, height: viewport.height };
  return fitAspectRatio(base, frame.aspectRatio, viewport);
}
