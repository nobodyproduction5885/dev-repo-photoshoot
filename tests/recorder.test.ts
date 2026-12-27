import { describe, expect, it } from "vitest";
import { rankSelectors, redactDiagnostic, publicRoute } from "../src/server/recorder-selectors";
import { buildRecorderPack, checkpointPrefix } from "../src/server/recorder-save";
import { buildProjectConfiguration } from "../src/server/project-create";
import type { RecordedStep } from "../src/shared/recording";

describe("recorder selectors and pack proposal", () => {
  const facts = { tag: "button", testId: "study", role: "button", name: "Open study", label: "", formName: "", id: "radix-123456", title: "", placeholder: "", sensitive: false };
  it("ranks semantic choices before weak generated IDs and excludes sensitive targets", () => {
    const ranked = rankSelectors(facts);
    expect(ranked.map(item => item.kind)).toEqual(["testId", "role", "css", "css"]);
    expect(ranked[2].confidence).toBe("low");
    expect(ranked[2].warning).toMatch(/Generated IDs/);
    expect(rankSelectors({ ...facts, sensitive: true })).toEqual([]);
    expect(rankSelectors({ ...facts, testId: "", role: "", name: "", label: "Language" })[0].kind).toBe("label");
  });
  it("redacts credentials, headers, HTML and query values from diagnostics", () => {
    for (const text of ["Cookie: sid=abc", "Authorization: Bearer private", "api_key=private", "<html>private</html>", "failed http://127.0.0.1/?q=private"]) expect(redactDiagnostic(text)).toBe("[redacted diagnostic]");
    expect(publicRoute("http://127.0.0.1:1000/?token=private#/read/23?q=private")).toBe("/#/read/23");
  });
  it("builds checkpoint prefixes and shares the mobile variant scene", () => {
    const bundle = buildProjectConfiguration({ root: ".", name: "Fixture", url: "http://127.0.0.1" });
    const scene = bundle.scenes[0];
    const steps: RecordedStep[] = [{ id: "one", step: { action: "wait", milliseconds: 30 } }, { id: "two", step: { action: "goto", path: "/#/study" } }];
    const prefix = checkpointPrefix(scene, steps, 1);
    const files = buildRecorderPack({ ...bundle, root: "." }, scene, steps, [{ id: "reader", name: "Reader", through: 1, prefix, valid: true }], { id: "workflow", name: "Workflow", includeMobile: true }, { width: 960, height: 720 });
    const shots = files.filter(file => file.path.includes("/shots/")).map(file => file.value as { sceneId: string; viewport: { width: number; height: number } });
    expect(shots).toHaveLength(2);
    expect(shots[0].viewport).toMatchObject({ width: 960, height: 720 });
    expect(shots[0].sceneId).toBe(shots[1].sceneId);
    const savedScene = files.find(file => file.path.includes("workflow-reader.json"))!.value as { steps: unknown[] };
    expect(savedScene.steps).toHaveLength(1);
    expect(() => buildRecorderPack({ ...bundle, root: "." }, scene, [{ id: "point", step: { action: "clickPoint", x: 0.5, y: 0.5 } }], [{ id: "reader", name: "Reader", through: 1, prefix, valid: true }], { id: "workflow", name: "Workflow", includeMobile: true })).toThrow(/separate recording/);
    expect(JSON.stringify(files)).not.toMatch(/pointBinding|selectorChoice/);
    expect(checkpointPrefix(scene, [...steps].reverse(), 1)).not.toBe(prefix);
  });
});
