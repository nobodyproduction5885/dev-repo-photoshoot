import { describe, expect, it } from "vitest";
import {
  clampPixelRect,
  fallbackFrame,
  fitAspectRatio,
  normalizedToPixels,
  parseAspectRatio
} from "../src/shared/frame";

const viewport = { width: 1000, height: 800 };

describe("frame math", () => {
  it("converts normalized coordinates to CSS pixels", () => {
    expect(normalizedToPixels({ x: 0.1, y: 0.2, width: 0.5, height: 0.25 }, viewport))
      .toEqual({ x: 100, y: 160, width: 500, height: 200 });
  });

  it("clamps negative origins", () => {
    expect(clampPixelRect({ x: -20, y: -10, width: 100, height: 100 }, viewport))
      .toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it("clamps dimensions to the viewport", () => {
    expect(clampPixelRect({ x: 900, y: 700, width: 500, height: 500 }, viewport))
      .toEqual({ x: 900, y: 700, width: 100, height: 100 });
  });

  it("parses colon aspect ratios", () => {
    expect(parseAspectRatio("16:9")).toBeCloseTo(16 / 9);
  });

  it("rejects malformed aspect ratios", () => {
    expect(parseAspectRatio("wide")).toBeUndefined();
    expect(parseAspectRatio("0:9")).toBeUndefined();
  });

  it("expands a tall rectangle around its center", () => {
    expect(fitAspectRatio({ x: 400, y: 200, width: 100, height: 200 }, "1:1", viewport))
      .toEqual({ x: 350, y: 200, width: 200, height: 200 });
  });

  it("returns the full viewport for viewport framing", () => {
    expect(fallbackFrame({ kind: "viewport" }, viewport))
      .toEqual({ x: 0, y: 0, width: 1000, height: 800 });
  });

  it("uses anchor fallback coordinates when the selector is unavailable", () => {
    const result = fallbackFrame({
      kind: "anchor",
      selector: "#missing",
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      fallback: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
    }, viewport);
    expect(result).toEqual({ x: 100, y: 80, width: 800, height: 640 });
  });
});
