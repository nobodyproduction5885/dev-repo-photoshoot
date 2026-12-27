import { describe, expect, it } from "vitest";
import type { ShotStep } from "../src/shared/types";
import {
  addClickPoint,
  clickPointEntries,
  moveClickPoint,
  normalizePointCoordinate,
  removeClickPoint,
  updateClickPoint
} from "../src/shared/point-actions";

describe("point action helpers", () => {
  it("clamps and rounds normalized coordinates", () => {
    expect(normalizePointCoordinate(-0.2)).toBe(0);
    expect(normalizePointCoordinate(1.4)).toBe(1);
    expect(normalizePointCoordinate(0.123456)).toBe(0.1235);
    expect(normalizePointCoordinate(Number.NaN)).toBe(0);
  });

  it("adds a labeled point after the selected global step", () => {
    const steps: ShotStep[] = [
      { action: "goto", path: "/dashboard" },
      { action: "wait", milliseconds: 100 },
      { action: "click", selector: "[data-ready]" }
    ];

    expect(addClickPoint(steps, { x: 0.4, y: 0.6, label: "  Open menu  " }, 1)).toEqual([
      steps[0],
      steps[1],
      { action: "clickPoint", x: 0.4, y: 0.6, label: "Open menu" },
      steps[2]
    ]);
  });

  it("enumerates only point actions while preserving their global positions", () => {
    const steps: ShotStep[] = [
      { action: "wait", milliseconds: 50 },
      { action: "clickPoint", x: 0.1, y: 0.2, label: "First" },
      { action: "press", key: "Escape" },
      { action: "clickPoint", x: 0.7, y: 0.8 }
    ];

    expect(clickPointEntries(steps)).toEqual([
      { stepIndex: 1, pointNumber: 1, step: steps[1] },
      { stepIndex: 3, pointNumber: 2, step: steps[3] }
    ]);
  });

  it("updates coordinates and removes an empty label without touching other steps", () => {
    const steps: ShotStep[] = [
      { action: "wait", milliseconds: 25 },
      { action: "clickPoint", x: 0.2, y: 0.3, label: "Old" }
    ];

    const updated = updateClickPoint(steps, 1, { x: 4, y: -2, label: "" });
    expect(updated).toEqual([
      steps[0],
      { action: "clickPoint", x: 1, y: 0 }
    ]);
    expect(steps[1]).toEqual({ action: "clickPoint", x: 0.2, y: 0.3, label: "Old" });
  });

  it("preserves label whitespace while a controlled editor is typing", () => {
    const steps: ShotStep[] = [{ action: "clickPoint", x: 0.2, y: 0.3, label: "Open" }];
    expect(updateClickPoint(steps, 0, { label: "Open " })[0]).toEqual({
      action: "clickPoint",
      x: 0.2,
      y: 0.3,
      label: "Open "
    });
  });

  it("moves and removes only a selected point action", () => {
    const steps: ShotStep[] = [
      { action: "goto", path: "/" },
      { action: "clickPoint", x: 0.5, y: 0.5 },
      { action: "wait", milliseconds: 200 }
    ];

    const moved = moveClickPoint(steps, 1, 1);
    expect(moved.stepIndex).toBe(2);
    expect(moved.steps).toEqual([steps[0], steps[2], steps[1]]);
    expect(removeClickPoint(moved.steps, 2)).toEqual([steps[0], steps[2]]);
    expect(removeClickPoint(steps, 0)).toBe(steps);
  });
});
