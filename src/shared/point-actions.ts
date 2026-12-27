import type { ShotStep } from "./types.js";

export type ClickPointStep = Extract<ShotStep, { action: "clickPoint" }>;

export interface ClickPointEntry {
  stepIndex: number;
  pointNumber: number;
  step: ClickPointStep;
}

export function normalizePointCoordinate(value: number): number {
  const finite = Number.isFinite(value) ? value : 0;
  return Number(Math.max(0, Math.min(1, finite)).toFixed(4));
}

export function clickPointEntries(steps: ShotStep[]): ClickPointEntry[] {
  let pointNumber = 0;
  const points: ClickPointEntry[] = [];
  steps.forEach((step, stepIndex) => {
    if (step.action !== "clickPoint") return;
    pointNumber += 1;
    points.push({ stepIndex, pointNumber, step });
  });
  return points;
}

export function addClickPoint(
  steps: ShotStep[],
  point: { x: number; y: number; label?: string },
  afterStepIndex?: number
): ShotStep[] {
  const label = point.label?.trim();
  const step: ClickPointStep = {
    action: "clickPoint",
    x: normalizePointCoordinate(point.x),
    y: normalizePointCoordinate(point.y),
    ...(label ? { label } : {})
  };
  const insertionIndex = afterStepIndex === undefined
    ? steps.length
    : Math.max(0, Math.min(steps.length, Math.trunc(afterStepIndex) + 1));
  return [...steps.slice(0, insertionIndex), step, ...steps.slice(insertionIndex)];
}

export function updateClickPoint(
  steps: ShotStep[],
  stepIndex: number,
  patch: Partial<Pick<ClickPointStep, "x" | "y" | "label">>
): ShotStep[] {
  const current = steps[stepIndex];
  if (!current || current.action !== "clickPoint") return steps;

  const next: ClickPointStep = {
    ...current,
    x: normalizePointCoordinate(patch.x ?? current.x),
    y: normalizePointCoordinate(patch.y ?? current.y)
  };
  if (Object.prototype.hasOwnProperty.call(patch, "label")) {
    if (patch.label) next.label = patch.label.slice(0, 120);
    else delete next.label;
  }

  return steps.map((step, index) => index === stepIndex ? next : step);
}

export function removeClickPoint(steps: ShotStep[], stepIndex: number): ShotStep[] {
  if (steps[stepIndex]?.action !== "clickPoint") return steps;
  return steps.filter((_step, index) => index !== stepIndex);
}

export function moveClickPoint(
  steps: ShotStep[],
  stepIndex: number,
  direction: -1 | 1
): { steps: ShotStep[]; stepIndex: number } {
  if (steps[stepIndex]?.action !== "clickPoint") return { steps, stepIndex };
  const target = stepIndex + direction;
  if (target < 0 || target >= steps.length) return { steps, stepIndex };
  const next = [...steps];
  [next[stepIndex], next[target]] = [next[target], next[stepIndex]];
  return { steps: next, stepIndex: target };
}
