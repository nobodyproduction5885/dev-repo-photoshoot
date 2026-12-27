import { describe, expect, it } from "vitest";
import { expandTargetEnvironment, isReadyStatus } from "../src/server/target-process";

describe("target environment expansion", () => {
  it("expands photoshoot runtime variables without mutating unrelated values", () => {
    expect(expandTargetEnvironment({
      PORT: "${PHOTOSHOOT_PORT}",
      ROOT: "${PROJECT_ROOT}/fixture",
      NODE: "${PHOTOSHOOT_NODE}",
      PYTHONPATH: "${PROJECT_ROOT}${PATH_SEPARATOR}${PROJECT_ROOT}/src",
      MODE: "demo"
    }, {
      PHOTOSHOOT_PORT: "43123",
      PHOTOSHOOT_NODE: "C:/runtime/node.exe",
      PROJECT_ROOT: "C:/repo",
      PATH_SEPARATOR: ";"
    })).toEqual({
      PORT: "43123",
      ROOT: "C:/repo/fixture",
      NODE: "C:/runtime/node.exe",
      PYTHONPATH: "C:/repo;C:/repo/src",
      MODE: "demo"
    });
  });

  it("rejects unknown variables instead of expanding them to empty strings", () => {
    expect(() => expandTargetEnvironment({ VALUE: "${UNKNOWN}" }, {})).toThrow(/Unsupported target variable: UNKNOWN/);
  });

  it("requires an actual successful readiness response", () => {
    expect(isReadyStatus(200)).toBe(true);
    expect(isReadyStatus(204)).toBe(true);
    expect(isReadyStatus(301)).toBe(false);
    expect(isReadyStatus(401)).toBe(false);
    expect(isReadyStatus(404)).toBe(false);
    expect(isReadyStatus(500)).toBe(false);
  });
});
